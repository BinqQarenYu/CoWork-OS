"""CoWork OS Architecture Bridge addon for Blender 4.x / 5.3+.

Exposes a localhost-only JSON HTTP bridge on 127.0.0.1:17642 matching the
endpoints of CoWork OS's `connectors/blender-mcp` MCP server. All `bpy`
operations are marshaled onto Blender's main thread via a queue + timer.
"""

from __future__ import annotations

import fnmatch
import http.server
import json
import math
import os
import queue
import socketserver
import sys
import threading
import traceback
from typing import Any, Callable, Dict, List, Optional, Tuple

import bpy
import mathutils
from bpy.props import BoolProperty, IntProperty

bl_info = {
    "name": "CoWork Architecture Bridge",
    "author": "CoWork OS Contributors",
    "version": (1, 0, 0),
    "blender": (4, 0, 0),
    "location": "View3D > Sidebar > CoWork Bridge",
    "description": "Localhost HTTP bridge for CoWork OS Blender Architecture MCP connector",
    "category": "Interface",
}

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 17642
MAIN_THREAD_TIMEOUT_SEC = 115.0

_task_queue: "queue.Queue[Tuple[Callable[[], Any], threading.Event, Dict[str, Any]]]" = queue.Queue()
_bridge_server: Optional["_BridgeHTTPServer"] = None
_bridge_thread: Optional[threading.Thread] = None
_bridge_lock = threading.Lock()
_bridge_port: int = DEFAULT_PORT


def _srgb_channel_to_linear(c: float) -> float:
    if c <= 0.04045:
        return c / 12.92
    return ((c + 0.055) / 1.055) ** 2.4


def _parse_rgba(value: Any, default: Tuple[float, float, float, float] = (0.8, 0.8, 0.8, 1.0)) -> Tuple[float, float, float, float]:
    if isinstance(value, str):
        s = value.strip().lstrip("#")
        if len(s) in (6, 8):
            try:
                r = _srgb_channel_to_linear(int(s[0:2], 16) / 255.0)
                g = _srgb_channel_to_linear(int(s[2:4], 16) / 255.0)
                b = _srgb_channel_to_linear(int(s[4:6], 16) / 255.0)
                a = int(s[6:8], 16) / 255.0 if len(s) == 8 else 1.0
                return (r, g, b, a)
            except ValueError:
                return default
    if isinstance(value, (list, tuple)) and len(value) >= 3:
        vals = [float(v) for v in value[:4]]
        if any(v > 1.0 for v in vals[:3]):
            vals = [_srgb_channel_to_linear(v / 255.0) for v in vals[:3]] + (
                [vals[3] / 255.0 if vals[3] > 1.0 else vals[3]] if len(vals) == 4 else [1.0]
            )
        elif len(vals) == 3:
            vals.append(1.0)
        return (vals[0], vals[1], vals[2], vals[3])
    return default


def _ensure_node_tree(data_block: Any) -> Any:
    tree = getattr(data_block, "node_tree", None)
    if tree is None and hasattr(data_block, "use_nodes"):
        data_block.use_nodes = True
        tree = getattr(data_block, "node_tree", None)
    return tree


def _set_render_format_from_path(scene: bpy.types.Scene, output_path: str) -> None:
    ext = os.path.splitext(output_path)[1].lower()
    settings = scene.render.image_settings
    if ext in (".jpg", ".jpeg"):
        settings.file_format = "JPEG"
    elif ext == ".exr":
        settings.file_format = "OPEN_EXR"
    else:
        settings.file_format = "PNG"


def _apply_metric_millimeters(scene: bpy.types.Scene) -> None:
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.length_unit = "MILLIMETERS"
    scene.unit_settings.scale_length = 1.0


def _purge_unused_datablocks() -> None:
    for collection in (
        bpy.data.meshes,
        bpy.data.materials,
        bpy.data.cameras,
        bpy.data.lights,
        bpy.data.curves,
        bpy.data.images,
    ):
        for block in list(collection):
            if block.users == 0:
                try:
                    collection.remove(block)
                except Exception:
                    pass


def _create_or_update_material(name: str, spec: Dict[str, Any]) -> Dict[str, Any]:
    mat = bpy.data.materials.get(name)
    if mat is None:
        mat = bpy.data.materials.new(name=name)
    tree = _ensure_node_tree(mat)
    if tree is None:
        raise RuntimeError(f"Material '{name}' has no node tree")

    nodes = tree.nodes
    links = tree.links
    bsdf = next((n for n in nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf is None:
        bsdf = nodes.new(type="ShaderNodeBsdfPrincipled")
    output = next((n for n in nodes if n.type == "OUTPUT_MATERIAL"), None)
    if output is None:
        output = nodes.new(type="ShaderNodeOutputMaterial")
    if not any(l.from_node == bsdf and l.to_node == output for l in links):
        links.new(bsdf.outputs["BSDF"], output.inputs["Surface"])

    applied: Dict[str, Any] = {}
    color_val = spec.get("baseColor", spec.get("color"))
    if color_val is not None and "Base Color" in bsdf.inputs:
        rgba = _parse_rgba(color_val)
        bsdf.inputs["Base Color"].default_value = rgba
        applied["baseColor"] = list(rgba)

    scalar_map = [
        ("metallic", "Metallic"),
        ("roughness", "Roughness"),
        ("ior", "IOR"),
        ("alpha", "Alpha"),
        ("emissionStrength", "Emission Strength"),
    ]
    for src_key, socket_name in scalar_map:
        if src_key in spec and spec[src_key] is not None and socket_name in bsdf.inputs:
            val = float(spec[src_key])
            bsdf.inputs[socket_name].default_value = val
            applied[src_key] = val

    trans_val = spec.get("transmissionWeight", spec.get("transmission"))
    if trans_val is not None:
        for candidate in ("Transmission Weight", "Transmission"):
            if candidate in bsdf.inputs:
                bsdf.inputs[candidate].default_value = float(trans_val)
                applied["transmissionWeight"] = float(trans_val)
                break

    if "emissionColor" in spec and spec["emissionColor"] is not None:
        rgba = _parse_rgba(spec["emissionColor"])
        for candidate in ("Emission Color", "Emission"):
            if candidate in bsdf.inputs:
                bsdf.inputs[candidate].default_value = rgba
                applied["emissionColor"] = list(rgba)
                break

    return applied


def _object_matches_pattern(obj: bpy.types.Object, pattern: str) -> bool:
    pat_lower = pattern.lower()
    candidates = [obj.name] + [col.name for col in obj.users_collection]
    for cand in candidates:
        cand_lower = cand.lower()
        if cand_lower == pat_lower:
            return True
        if fnmatch.fnmatchcase(cand_lower, pat_lower):
            return True
        if pat_lower in cand_lower:
            return True
    return False


def _assign_material_to_object(obj: bpy.types.Object, mat: bpy.types.Material) -> None:
    if not hasattr(obj.data, "materials"):
        return
    if len(obj.data.materials) == 0:
        obj.data.materials.append(mat)
    else:
        obj.data.materials[0] = mat


def _resolve_render_engine(requested: str) -> str:
    items = {e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items}
    if requested == "CYCLES":
        return "CYCLES"
    if requested in items:
        return requested
    if requested == "BLENDER_EEVEE_NEXT" and "BLENDER_EEVEE" in items:
        return "BLENDER_EEVEE"
    if requested == "BLENDER_EEVEE" and "BLENDER_EEVEE_NEXT" in items:
        return "BLENDER_EEVEE_NEXT"
    raise ValueError(f"Unsupported render engine '{requested}'. Available: {sorted(items)}")


# ---------------- Endpoint Handlers (Main Thread) ----------------


def _handle_health(_body: Dict[str, Any]) -> Dict[str, Any]:
    scene = bpy.context.scene
    return {
        "ok": True,
        "app": "blender",
        "version": bpy.app.version_string,
        "scene": scene.name,
        "unitSystem": scene.unit_settings.system,
        "lengthUnit": scene.unit_settings.length_unit,
        "scaleLength": scene.unit_settings.scale_length,
        "renderEngine": scene.render.engine,
        "objectCount": len(bpy.data.objects),
        "filepath": bpy.data.filepath,
    }


def _handle_open_scene(body: Dict[str, Any]) -> Dict[str, Any]:
    file_path = str(body.get("filePath") or "").strip()
    if not file_path or not os.path.isfile(file_path):
        raise FileNotFoundError(f"Blender scene file not found: {file_path}")
    bpy.ops.wm.open_mainfile(filepath=file_path)
    scene = bpy.context.scene
    return {
        "ok": True,
        "filePath": file_path,
        "scene": scene.name,
        "objectCount": len(bpy.data.objects),
        "unitSystem": scene.unit_settings.system,
        "lengthUnit": scene.unit_settings.length_unit,
    }


def _handle_create_scene(body: Dict[str, Any]) -> Dict[str, Any]:
    project_id = str(body.get("projectId") or "")
    scene_path = str(body.get("scenePath") or "").strip()
    if not scene_path:
        raise ValueError("scenePath is required")
    if os.path.isfile(scene_path) and not body.get("force"):
        raise ValueError(
            "scenePath already exists; pass force=true to overwrite it, "
            "or choose a new versioned path (accepted baselines are preserved)"
        )

    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)

    scene = bpy.context.scene
    for col in list(bpy.data.collections):
        if col != scene.collection and col.users == 0:
            try:
                bpy.data.collections.remove(col)
            except Exception:
                pass
    _purge_unused_datablocks()
    _apply_metric_millimeters(scene)

    parent = os.path.dirname(os.path.abspath(scene_path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=scene_path)

    return {
        "ok": True,
        "projectId": project_id,
        "scenePath": scene_path,
        "unitSystem": scene.unit_settings.system,
        "lengthUnit": scene.unit_settings.length_unit,
        "scaleLength": scene.unit_settings.scale_length,
    }


def _handle_import_model(body: Dict[str, Any]) -> Dict[str, Any]:
    project_id = str(body.get("projectId") or "")
    model_path = str(body.get("modelPath") or "").strip()
    preserve_layers = bool(body.get("preserveLayers", True))
    if not model_path or not os.path.isfile(model_path):
        raise FileNotFoundError(f"Model file not found: {model_path}")

    before = set(bpy.data.objects.keys())
    ext = os.path.splitext(model_path)[1].lower()
    if ext == ".obj":
        if hasattr(bpy.ops.wm, "obj_import"):
            bpy.ops.wm.obj_import(filepath=model_path)
        else:
            bpy.ops.import_scene.obj(filepath=model_path)
    elif ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=model_path)
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=model_path)
    elif ext == ".stl":
        if hasattr(bpy.ops.wm, "stl_import"):
            bpy.ops.wm.stl_import(filepath=model_path)
        else:
            bpy.ops.import_mesh.stl(filepath=model_path)
    elif ext == ".ply":
        if hasattr(bpy.ops.wm, "ply_import"):
            bpy.ops.wm.ply_import(filepath=model_path)
        else:
            bpy.ops.import_mesh.ply(filepath=model_path)
    elif ext == ".blend":
        scene_col = bpy.context.scene.collection
        with bpy.data.libraries.load(model_path, link=False) as (data_from, data_to):
            data_to.objects = list(data_from.objects)
        for obj in data_to.objects:
            if obj is not None and obj.name not in scene_col.objects:
                scene_col.objects.link(obj)
    else:
        raise ValueError(f"Unsupported model extension '{ext}' for {model_path}")

    imported = [name for name in bpy.data.objects.keys() if name not in before]
    return {
        "ok": True,
        "projectId": project_id,
        "modelPath": model_path,
        "preserveLayers": preserve_layers,
        "importedObjects": imported,
    }


def _handle_create_material(body: Dict[str, Any]) -> Dict[str, Any]:
    project_id = str(body.get("projectId") or "")
    name = str(body.get("name") or "").strip()
    spec = body.get("material") or {}
    if not name:
        raise ValueError("Material name is required")
    if not isinstance(spec, dict):
        raise ValueError("material must be an object")
    applied = _create_or_update_material(name, spec)
    return {"ok": True, "projectId": project_id, "name": name, "applied": applied}


def _handle_assign_materials_by_layer(body: Dict[str, Any]) -> Dict[str, Any]:
    project_id = str(body.get("projectId") or "")
    material_map = body.get("materialMap") or {}
    if not isinstance(material_map, dict):
        raise ValueError("materialMap must be an object")

    mesh_like = {"MESH", "CURVE", "SURFACE", "META", "FONT"}
    assigned: List[Dict[str, str]] = []
    unmatched: List[str] = []

    for pattern, spec in material_map.items():
        if isinstance(spec, dict):
            mat_name = str(spec.get("name") or pattern)
            _create_or_update_material(mat_name, spec)
            mat = bpy.data.materials[mat_name]
        elif isinstance(spec, str):
            mat_name = spec.strip() or pattern
            mat = bpy.data.materials.get(mat_name) or bpy.data.materials.new(name=mat_name)
        else:
            raise ValueError(f"Invalid material spec for pattern '{pattern}'")

        matched_any = False
        for obj in bpy.data.objects:
            if obj.type not in mesh_like:
                continue
            if _object_matches_pattern(obj, pattern):
                _assign_material_to_object(obj, mat)
                assigned.append({"object": obj.name, "material": mat.name, "pattern": pattern})
                matched_any = True
        if not matched_any:
            unmatched.append(pattern)

    return {
        "ok": True,
        "projectId": project_id,
        "assigned": assigned,
        "unmatchedPatterns": unmatched,
    }


def _handle_setup_camera(body: Dict[str, Any]) -> Dict[str, Any]:
    project_id = str(body.get("projectId") or "")
    cam_spec = body.get("camera") or {}
    if not isinstance(cam_spec, dict):
        raise ValueError("camera must be an object")

    name = str(cam_spec.get("name") or "ArchCamera")
    scale = 0.001 if cam_spec.get("units") == "mm" else 1.0

    cam_obj = bpy.data.objects.get(name)
    if cam_obj is not None and cam_obj.type != "CAMERA":
        raise ValueError(f"Object '{name}' exists and is not a camera")

    if cam_obj is None:
        cam_data = bpy.data.cameras.new(name=name)
        cam_data.lens = 35.0
        cam_data.clip_start = 0.05
        cam_data.clip_end = 5000.0
        cam_obj = bpy.data.objects.new(name=name, object_data=cam_data)
        bpy.context.scene.collection.objects.link(cam_obj)
    else:
        cam_data = cam_obj.data
        if cam_obj.name not in bpy.context.scene.collection.objects:
            bpy.context.scene.collection.objects.link(cam_obj)

    if "location" in cam_spec and cam_spec["location"] is not None:
        loc = [float(v) * scale for v in cam_spec["location"][:3]]
        cam_obj.location = mathutils.Vector(loc)

    target = cam_spec.get("target", cam_spec.get("lookAt"))
    if target is not None:
        tgt_vec = mathutils.Vector([float(v) * scale for v in target[:3]])
        direction = tgt_vec - cam_obj.location
        if direction.length > 1e-6:
            cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    elif "rotationEuler" in cam_spec and cam_spec["rotationEuler"] is not None:
        rot = [float(v) for v in cam_spec["rotationEuler"][:3]]
        cam_obj.rotation_euler = mathutils.Euler(rot, "XYZ")

    lens = cam_spec.get("lens", cam_spec.get("focalLength"))
    if lens is not None:
        cam_data.lens = float(lens)
    if cam_spec.get("sensorWidth") is not None:
        cam_data.sensor_width = float(cam_spec["sensorWidth"])
    if cam_spec.get("clipStart") is not None:
        cam_data.clip_start = float(cam_spec["clipStart"])
    if cam_spec.get("clipEnd") is not None:
        cam_data.clip_end = float(cam_spec["clipEnd"])

    make_active = bool(cam_spec.get("active", True))
    if make_active:
        bpy.context.scene.camera = cam_obj

    return {
        "ok": True,
        "projectId": project_id,
        "cameraName": cam_obj.name,
        "location": [round(v, 6) for v in cam_obj.location],
        "rotationEuler": [round(v, 6) for v in cam_obj.rotation_euler],
        "lens": cam_data.lens,
        "active": bpy.context.scene.camera == cam_obj,
    }


def _configure_world_lighting(scene: bpy.types.Scene, lighting: Dict[str, Any]) -> bool:
    has_world_cfg = any(k in lighting for k in ("worldColor", "worldStrength", "sky"))
    if not has_world_cfg:
        return False

    world = scene.world
    if world is None:
        world = bpy.data.worlds.new(name="ArchWorld")
        scene.world = world
    tree = _ensure_node_tree(world)
    if tree is None:
        return False

    nodes = tree.nodes
    links = tree.links
    bg = next((n for n in nodes if n.type == "BACKGROUND"), None)
    if bg is None:
        bg = nodes.new(type="ShaderNodeBackground")
    out = next((n for n in nodes if n.type == "OUTPUT_WORLD"), None)
    if out is None:
        out = nodes.new(type="ShaderNodeOutputWorld")
    if not any(l.from_node == bg and l.to_node == out for l in links):
        links.new(bg.outputs["Background"], out.inputs["Surface"])

    sky_cfg = lighting.get("sky")
    if sky_cfg:
        sky_node = next((n for n in nodes if n.type == "TEX_SKY"), None)
        if sky_node is None:
            sky_node = nodes.new(type="ShaderNodeTexSky")
        sky_types = [e.identifier for e in sky_node.bl_rna.properties["sky_type"].enum_items]
        requested_type = sky_cfg.get("skyType") if isinstance(sky_cfg, dict) else None
        if requested_type and requested_type in sky_types:
            sky_node.sky_type = requested_type
        else:
            for candidate in ("SINGLE_SCATTERING", "MULTIPLE_SCATTERING", "NISHITA", "PREETHAM"):
                if candidate in sky_types:
                    sky_node.sky_type = candidate
                    break
        if isinstance(sky_cfg, dict):
            if sky_cfg.get("sunElevationDeg") is not None and hasattr(sky_node, "sun_elevation"):
                sky_node.sun_elevation = math.radians(float(sky_cfg["sunElevationDeg"]))
            if sky_cfg.get("sunRotationDeg") is not None and hasattr(sky_node, "sun_rotation"):
                sky_node.sun_rotation = math.radians(float(sky_cfg["sunRotationDeg"]))
            if sky_cfg.get("sunDisc") is not None and hasattr(sky_node, "sun_disc"):
                sky_node.sun_disc = bool(sky_cfg["sunDisc"])
            if sky_cfg.get("airDensity") is not None and hasattr(sky_node, "air_density"):
                sky_node.air_density = float(sky_cfg["airDensity"])
            if sky_cfg.get("ozoneDensity") is not None and hasattr(sky_node, "ozone_density"):
                sky_node.ozone_density = float(sky_cfg["ozoneDensity"])
            if sky_cfg.get("strength") is not None:
                bg.inputs["Strength"].default_value = float(sky_cfg["strength"])
        links.new(sky_node.outputs["Color"], bg.inputs["Color"])
    elif "worldColor" in lighting and lighting["worldColor"] is not None:
        bg.inputs["Color"].default_value = _parse_rgba(lighting["worldColor"])

    if "worldStrength" in lighting and lighting["worldStrength"] is not None:
        bg.inputs["Strength"].default_value = float(lighting["worldStrength"])
    return True


def _upsert_light(spec: Dict[str, Any], default_scale: float) -> str:
    name = str(spec.get("name") or "ArchLight")
    light_type = str(spec.get("type") or "SUN").upper()
    scale = 0.001 if spec.get("units") == "mm" else default_scale

    light_obj = bpy.data.objects.get(name)
    if light_obj is not None and light_obj.type != "LIGHT":
        raise ValueError(f"Object '{name}' exists and is not a light")

    if light_obj is None:
        light_data = bpy.data.lights.new(name=name, type=light_type)
        light_obj = bpy.data.objects.new(name=name, object_data=light_data)
        bpy.context.scene.collection.objects.link(light_obj)
    else:
        light_data = light_obj.data
        light_data.type = light_type
        if light_obj.name not in bpy.context.scene.collection.objects:
            bpy.context.scene.collection.objects.link(light_obj)

    if spec.get("energy") is not None:
        light_data.energy = float(spec["energy"])
    if spec.get("color") is not None:
        rgba = _parse_rgba(spec["color"])
        light_data.color = (rgba[0], rgba[1], rgba[2])
    if light_type == "AREA" and spec.get("size") is not None:
        light_data.size = float(spec["size"]) * scale
    if light_type == "SUN":
        if spec.get("angleDeg") is not None:
            light_data.angle = math.radians(float(spec["angleDeg"]))
        elif spec.get("angle") is not None:
            light_data.angle = float(spec["angle"])

    if spec.get("location") is not None:
        light_obj.location = mathutils.Vector([float(v) * scale for v in spec["location"][:3]])

    target = spec.get("target", spec.get("lookAt"))
    if target is not None:
        tgt_vec = mathutils.Vector([float(v) * scale for v in target[:3]])
        direction = tgt_vec - light_obj.location
        if direction.length > 1e-6:
            light_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    elif spec.get("rotationEuler") is not None:
        light_obj.rotation_euler = mathutils.Euler([float(v) for v in spec["rotationEuler"][:3]], "XYZ")
    elif light_type == "SUN" and (
        spec.get("elevationDeg") is not None or spec.get("azimuthDeg") is not None
    ):
        elev = float(spec.get("elevationDeg", 45.0))
        azim = float(spec.get("azimuthDeg", 45.0))
        light_obj.rotation_euler = mathutils.Euler(
            (math.radians(90.0 - elev), 0.0, math.radians(azim)), "XYZ"
        )

    return light_obj.name


def _handle_setup_lighting(body: Dict[str, Any]) -> Dict[str, Any]:
    project_id = str(body.get("projectId") or "")
    lighting = body.get("lighting") or {}
    if not isinstance(lighting, dict):
        raise ValueError("lighting must be an object")

    scene = bpy.context.scene
    default_scale = 0.001 if lighting.get("units") == "mm" else 1.0
    world_updated = _configure_world_lighting(scene, lighting)

    light_specs: List[Dict[str, Any]] = []
    if isinstance(lighting.get("sun"), dict):
        sun_spec = dict(lighting["sun"])
        sun_spec.setdefault("name", "ArchSun")
        sun_spec.setdefault("type", "SUN")
        light_specs.append(sun_spec)
    if isinstance(lighting.get("lights"), list):
        for entry in lighting["lights"]:
            if isinstance(entry, dict):
                light_specs.append(entry)

    lights = [_upsert_light(spec, default_scale) for spec in light_specs]
    return {
        "ok": True,
        "projectId": project_id,
        "worldUpdated": world_updated,
        "lights": lights,
    }


def _handle_set_render_engine(body: Dict[str, Any]) -> Dict[str, Any]:
    project_id = str(body.get("projectId") or "")
    requested = str(body.get("engine") or "").strip()
    if not requested:
        raise ValueError("engine is required")

    scene = bpy.context.scene
    resolved = _resolve_render_engine(requested)
    scene.render.engine = resolved

    samples_val = body.get("samples")
    actual_samples: Optional[int] = None
    if samples_val is not None:
        samples_int = max(1, int(samples_val))
        if resolved == "CYCLES":
            scene.cycles.samples = samples_int
            actual_samples = scene.cycles.samples
        elif hasattr(scene, "eevee") and hasattr(scene.eevee, "taa_render_samples"):
            scene.eevee.taa_render_samples = samples_int
            actual_samples = scene.eevee.taa_render_samples
    else:
        if resolved == "CYCLES":
            actual_samples = scene.cycles.samples
        elif hasattr(scene, "eevee") and hasattr(scene.eevee, "taa_render_samples"):
            actual_samples = scene.eevee.taa_render_samples

    if body.get("resolutionX") is not None:
        scene.render.resolution_x = max(16, int(body["resolutionX"]))
    if body.get("resolutionY") is not None:
        scene.render.resolution_y = max(16, int(body["resolutionY"]))
    scene.render.resolution_percentage = 100

    return {
        "ok": True,
        "projectId": project_id,
        "requestedEngine": requested,
        "engine": scene.render.engine,
        "samples": actual_samples,
        "resolutionX": scene.render.resolution_x,
        "resolutionY": scene.render.resolution_y,
    }


def _handle_render_view(body: Dict[str, Any]) -> Dict[str, Any]:
    project_id = str(body.get("projectId") or "")
    output_path = str(body.get("outputPath") or "").strip()
    if not output_path:
        raise ValueError("outputPath is required")

    scene = bpy.context.scene
    camera_name = body.get("cameraName")
    if camera_name:
        cam_obj = bpy.data.objects.get(str(camera_name))
        if cam_obj is None or cam_obj.type != "CAMERA":
            raise ValueError(f"Camera not found: {camera_name}")
        scene.camera = cam_obj
    if scene.camera is None:
        raise ValueError("No active camera set in scene")

    parent = os.path.dirname(os.path.abspath(output_path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    scene.render.filepath = output_path
    _set_render_format_from_path(scene, output_path)
    bpy.ops.render.render(write_still=True)

    exists = os.path.isfile(output_path)
    size = os.path.getsize(output_path) if exists else 0
    return {
        "ok": bool(exists and size > 0),
        "projectId": project_id,
        "cameraName": scene.camera.name,
        "outputPath": output_path,
        "engine": scene.render.engine,
        "fileExists": exists,
        "fileSizeBytes": size,
    }


def _find_view3d_override() -> Optional[Dict[str, Any]]:
    wm = getattr(bpy.context, "window_manager", None)
    if wm is None:
        return None
    for win in wm.windows:
        screen = win.screen
        if screen is None:
            continue
        for area in screen.areas:
            if area.type == "VIEW_3D":
                region = next((r for r in area.regions if r.type == "WINDOW"), None)
                if region is not None:
                    return {"window": win, "screen": screen, "area": area, "region": region}
    return None


def _handle_capture_viewport(body: Dict[str, Any]) -> Dict[str, Any]:
    project_id = str(body.get("projectId") or "")
    output_path = str(body.get("outputPath") or "").strip()
    if not output_path:
        raise ValueError("outputPath is required")

    scene = bpy.context.scene
    parent = os.path.dirname(os.path.abspath(output_path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    scene.render.filepath = output_path
    _set_render_format_from_path(scene, output_path)

    override = _find_view3d_override()
    if override is not None:
        with bpy.context.temp_override(**override):
            bpy.ops.render.opengl(write_still=True)
        mode = "viewport_opengl"
    else:
        if scene.camera is None:
            _handle_setup_camera(
                {
                    "projectId": project_id,
                    "camera": {
                        "name": "ViewportFallbackCamera",
                        "location": [10.0, -10.0, 7.0],
                        "target": [0.0, 0.0, 1.5],
                        "lens": 35.0,
                        "active": True,
                    },
                }
            )
        bpy.ops.render.render(write_still=True)
        mode = "headless_render_fallback"

    exists = os.path.isfile(output_path)
    size = os.path.getsize(output_path) if exists else 0
    return {
        "ok": bool(exists and size > 0),
        "projectId": project_id,
        "outputPath": output_path,
        "mode": mode,
        "fileExists": exists,
        "fileSizeBytes": size,
    }


def _handle_save_scene(body: Dict[str, Any]) -> Dict[str, Any]:
    project_id = str(body.get("projectId") or "")
    file_path = str(body.get("filePath") or "").strip()
    if file_path:
        parent = os.path.dirname(os.path.abspath(file_path))
        if parent:
            os.makedirs(parent, exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=file_path)
    else:
        if not bpy.data.filepath:
            raise ValueError("filePath is required because the current scene has not been saved yet")
        bpy.ops.wm.save_mainfile()
    return {
        "ok": True,
        "projectId": project_id,
        "filePath": bpy.data.filepath,
    }


_HANDLERS: Dict[str, Callable[[Dict[str, Any]], Dict[str, Any]]] = {
    "health": _handle_health,
    "open_scene": _handle_open_scene,
    "create_scene": _handle_create_scene,
    "import_model": _handle_import_model,
    "assign_materials_by_layer": _handle_assign_materials_by_layer,
    "create_material": _handle_create_material,
    "setup_camera": _handle_setup_camera,
    "setup_lighting": _handle_setup_lighting,
    "set_render_engine": _handle_set_render_engine,
    "render_view": _handle_render_view,
    "capture_viewport": _handle_capture_viewport,
    "save_scene": _handle_save_scene,
}


# ---------------- Main-Thread Dispatcher & HTTP Server ----------------


def process_pending_once() -> int:
    """Drain queued bridge tasks on Blender's main thread. Returns count processed."""
    processed = 0
    while True:
        try:
            fn, done_event, box = _task_queue.get_nowait()
        except queue.Empty:
            break
        try:
            box["result"] = fn()
        except Exception as exc:
            box["error"] = str(exc)
            box["traceback"] = traceback.format_exc()
        finally:
            done_event.set()
            processed += 1
    return processed


def _timer_callback() -> Optional[float]:
    process_pending_once()
    return 0.05


def _run_on_main_thread(fn: Callable[[], Any]) -> Any:
    if threading.current_thread() is threading.main_thread():
        return fn()
    done_event = threading.Event()
    box: Dict[str, Any] = {}
    _task_queue.put((fn, done_event, box))
    if not done_event.wait(timeout=MAIN_THREAD_TIMEOUT_SEC):
        raise TimeoutError("Timed out waiting for Blender main thread to execute request")
    if "error" in box:
        raise RuntimeError(box["error"])
    return box.get("result")


class _BridgeHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def handle_error(self, request: Any, client_address: Any) -> None:
        _, exc, _ = sys.exc_info()
        if isinstance(exc, (ConnectionResetError, BrokenPipeError)):
            return
        super().handle_error(request, client_address)


class _BridgeRequestHandler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        return

    def _send_json(self, status: int, payload: Dict[str, Any]) -> None:
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _dispatch(self, endpoint: str, body: Dict[str, Any]) -> None:
        handler = _HANDLERS.get(endpoint)
        if handler is None:
            self._send_json(404, {"ok": False, "error": f"Unknown endpoint: /{endpoint}"})
            return
        try:
            result = _run_on_main_thread(lambda: handler(body))
            self._send_json(200, result)
        except FileNotFoundError as exc:
            self._send_json(404, {"ok": False, "error": str(exc)})
        except ValueError as exc:
            self._send_json(400, {"ok": False, "error": str(exc)})
        except Exception as exc:
            self._send_json(500, {"ok": False, "error": str(exc)})

    def do_GET(self) -> None:
        endpoint = self.path.split("?", 1)[0].strip("/")
        if endpoint != "health":
            self._send_json(405, {"ok": False, "error": "Mutating endpoints require POST"})
            return
        self._dispatch(endpoint, {})

    def do_POST(self) -> None:
        endpoint = self.path.split("?", 1)[0].strip("/")
        try:
            length = int(self.headers.get("Content-Length") or "0")
        except ValueError:
            self._send_json(400, {"ok": False, "error": "Invalid Content-Length"})
            return
        if length < 0 or length > 1_048_576:
            self._send_json(413, {"ok": False, "error": "Request body too large (max 1 MB)"})
            return
        body: Dict[str, Any] = {}
        if length > 0:
            raw = self.rfile.read(length)
            try:
                parsed = json.loads(raw.decode("utf-8"))
                if not isinstance(parsed, dict):
                    self._send_json(400, {"ok": False, "error": "JSON body must be an object"})
                    return
                body = parsed
            except json.JSONDecodeError as exc:
                self._send_json(400, {"ok": False, "error": f"Invalid JSON body: {exc}"})
                return
        self._dispatch(endpoint, body)


def is_bridge_running() -> bool:
    return _bridge_server is not None


def start_bridge(port: int = DEFAULT_PORT) -> bool:
    global _bridge_server, _bridge_thread, _bridge_port
    with _bridge_lock:
        if _bridge_server is not None:
            return True
        if not bpy.app.timers.is_registered(_timer_callback):
            bpy.app.timers.register(_timer_callback, first_interval=0.05, persistent=True)
        try:
            server = _BridgeHTTPServer((DEFAULT_HOST, int(port)), _BridgeRequestHandler)
        except OSError as exc:
            print(f"[CoWork Bridge] Could not bind {DEFAULT_HOST}:{port}: {exc}")
            return False
        _bridge_server = server
        _bridge_port = int(port)
        _bridge_thread = threading.Thread(
            target=server.serve_forever, name="CoWorkBlenderBridge", daemon=True
        )
        _bridge_thread.start()
        print(f"[CoWork Bridge] Listening on http://{DEFAULT_HOST}:{port}")
        return True


def stop_bridge() -> None:
    global _bridge_server, _bridge_thread
    with _bridge_lock:
        server = _bridge_server
        thread = _bridge_thread
        _bridge_server = None
        _bridge_thread = None
    if server is not None:
        try:
            server.shutdown()
            server.server_close()
        except Exception:
            pass
    if thread is not None and thread.is_alive():
        thread.join(timeout=2.0)
    if bpy.app.timers.is_registered(_timer_callback):
        try:
            bpy.app.timers.unregister(_timer_callback)
        except Exception:
            pass
    print("[CoWork Bridge] Stopped")


# ---------------- Addon Preferences, Operators & UI ----------------


class COWORK_AddonPreferences(bpy.types.AddonPreferences):
    bl_idname = __name__

    port: IntProperty(
        name="Bridge Port",
        description="Localhost HTTP port for CoWork OS Blender connector",
        default=DEFAULT_PORT,
        min=1024,
        max=65535,
    )
    auto_start: BoolProperty(
        name="Auto-start bridge on Blender launch",
        description="Automatically start listening on 127.0.0.1 when Blender opens",
        default=True,
    )

    def draw(self, context: bpy.types.Context) -> None:
        layout = self.layout
        layout.prop(self, "port")
        layout.prop(self, "auto_start")


class COWORK_OT_StartBridge(bpy.types.Operator):
    bl_idname = "cowork_bridge.start"
    bl_label = "Start CoWork Bridge"
    bl_description = "Start listening for CoWork OS Blender connector requests on localhost"

    def execute(self, context: bpy.types.Context) -> set[str]:
        port = getattr(context.scene, "cowork_bridge_port", DEFAULT_PORT)
        ok = start_bridge(port)
        context.scene.cowork_bridge_running = ok
        if ok:
            self.report({"INFO"}, f"CoWork Bridge listening on http://{DEFAULT_HOST}:{port}")
            return {"FINISHED"}
        self.report({"ERROR"}, f"Could not bind port {port}")
        return {"CANCELLED"}


class COWORK_OT_StopBridge(bpy.types.Operator):
    bl_idname = "cowork_bridge.stop"
    bl_label = "Stop CoWork Bridge"
    bl_description = "Stop the CoWork OS Blender bridge HTTP server"

    def execute(self, context: bpy.types.Context) -> set[str]:
        stop_bridge()
        context.scene.cowork_bridge_running = False
        self.report({"INFO"}, "CoWork Bridge stopped")
        return {"FINISHED"}


class COWORK_PT_BridgePanel(bpy.types.Panel):
    bl_label = "CoWork Bridge"
    bl_idname = "COWORK_PT_BridgePanel"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "CoWork Bridge"

    def draw(self, context: bpy.types.Context) -> None:
        layout = self.layout
        scene = context.scene
        layout.prop(scene, "cowork_bridge_port")
        if is_bridge_running():
            layout.operator("cowork_bridge.stop", text="Stop CoWork Bridge", icon="CANCEL")
            layout.label(text=f"Running on {DEFAULT_HOST}:{_bridge_port}", icon="CHECKMARK")
        else:
            layout.operator("cowork_bridge.start", text="Start CoWork Bridge", icon="PLAY")
            layout.label(text="Stopped", icon="PAUSE")


_CLASSES = (
    COWORK_AddonPreferences,
    COWORK_OT_StartBridge,
    COWORK_OT_StopBridge,
    COWORK_PT_BridgePanel,
)


def _auto_start_from_prefs() -> None:
    try:
        prefs_entry = bpy.context.preferences.addons.get(__name__)
        if prefs_entry is not None and hasattr(prefs_entry, "preferences"):
            prefs = prefs_entry.preferences
            if getattr(prefs, "auto_start", True):
                start_bridge(getattr(prefs, "port", DEFAULT_PORT))
            # auto_start explicitly off: do not start the bridge.
            return
        start_bridge(DEFAULT_PORT)
    except Exception as exc:
        print(f"[CoWork Bridge] Auto-start error: {exc}")


def register() -> None:
    bpy.types.Scene.cowork_bridge_port = IntProperty(
        name="Port",
        description="Localhost HTTP port for CoWork OS Blender connector",
        default=DEFAULT_PORT,
        min=1024,
        max=65535,
    )
    bpy.types.Scene.cowork_bridge_running = BoolProperty(
        name="Bridge Running",
        default=False,
    )
    for cls in _CLASSES:
        bpy.utils.register_class(cls)
    _auto_start_from_prefs()


def unregister() -> None:
    stop_bridge()
    for cls in reversed(_CLASSES):
        bpy.utils.unregister_class(cls)
    if hasattr(bpy.types.Scene, "cowork_bridge_port"):
        del bpy.types.Scene.cowork_bridge_port
    if hasattr(bpy.types.Scene, "cowork_bridge_running"):
        del bpy.types.Scene.cowork_bridge_running


if __name__ == "__main__":
    register()
