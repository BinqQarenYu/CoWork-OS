# Tool Adapter Guidance

The architect decides; tools execute and measure.

## AutoCAD and compatible DWG tools
Use for precise 2D geometry, layers, blocks, dimensions, annotation, details, xrefs, coordinate checks, and drawing production. Prefer named objects/layers and new-version saves. Query geometry after edits.

## FreeCAD
Use for parametric solids, Arch/BIM objects, constraints, quantities, IFC-oriented workflows, Python automation, and open-source experimentation. Keep design parameters explicit.

## Revit
Use for authoritative BIM elements, levels, rooms, families, schedules, sheets, phasing, coordination, and deliverables. Preserve element IDs and parameter provenance.

## SketchUp
Use for rapid massing, spatial studies, component-based options, and human-scale review. Do not treat approximate modelling as construction verification.

## Blender & CoWork OS Connectors
- **Blender 5.3 Metric Millimeters (`mm`) Standard:** Configure scenes with `scene.unit_settings.system = 'METRIC'`, `length_unit = 'MILLIMETERS'`, and `scale_length = 1.0` (1 Blender Unit = 1 meter so Cycles lighting, camera clipping, and PBR shaders behave accurately; convert user `mm` values via `mm / 1000.0` in `bpy` coordinates).
- **`BlenderMCP` (`uvx blender-mcp`, v2.0.0, `localhost:9876`):** Live 3D creation and visual critique server. Use `mcp_get_addon_status` to check addon handshake/libraries, `mcp_get_scene_info` to inspect scene objects/counts/sizes/positions, `mcp_execute_blender_code` to build and modify walls, slabs, roofs, openings, stairs, and massing in `bpy`, `mcp_look` (`mode="viewport"|"camera"|"angles"`, `shading="rendered"|"material"|"solid"|"wireframe"|"xray"`) to visually inspect proportions and multi-angle views, and `mcp_search_assets` / `mcp_import_asset` for Poly Haven textures, HDRIs, and models.
- **`mcp_blender` (`blender-mcp` CoWork connector, `BLENDER_MCP_BRIDGE_URL`, default `http://127.0.0.1:17642`):** Project-root-confined architectural production bridge (`cowork_blender_bridge.py`). Use `mcp_blender.health`, `mcp_blender.create_scene`, `mcp_blender.open_scene`, `mcp_blender.import_model`, `mcp_blender.create_material`, `mcp_blender.assign_materials_by_layer`, `mcp_blender.setup_camera`, `mcp_blender.setup_lighting`, `mcp_blender.set_render_engine` (`CYCLES` or `BLENDER_EEVEE` on Blender 5.x), `mcp_blender.render_view`, `mcp_blender.capture_viewport`, and `mcp_blender.save_scene`.
- **Pairing & Fallbacks:** Pair `BlenderMCP` (geometry creation + `mcp_look` visual critique) with `Blender` (project-confined scenes, materials, lighting, cameras, Cycles/Eevee renders, versioned `.blend` saves). Check `mcp_blender.health` and `mcp_get_addon_status` / `mcp_get_scene_info` first; if either bridge is offline, note the unavailability cleanly and output a tool-neutral action plan. Do not treat rendered realism as proof of buildability.
- **Optional Swiss-Knife — Bonsai / IfcOpenShell BIM (`ProfRino/bonsai-bim-skills`):** Use plain `bpy` + `Blender` (`17642`) by default for fast Client Presentation renders. When the user requests **IFC4 BIM elements or 2D architectural plan/section/elevation sheets**, use Bonsai (`IfcProject`/`IfcSite`/`IfcBuilding`/`IfcBuildingStorey`, `IfcWall`, `IfcOpeningElement`, `IfcRoof`, `IfcStair`, `IfcSpace`, and Bonsai Drawings) inside Blender 5.3.
- **`mcp_rhino` (`rhino-mcp`):** Optional when Rhino is installed — site boundaries, terrain/setbacks, massing geometry, 2D floor plans, viewport captures, and exporting geometry to Blender. Check `rhino.health` first and enforce `COWORK_ARCH_PROJECT_ROOT` workspace containment.
- **`mcp_comfyui` (`comfyui-mcp`):** Optional when ComfyUI is running — photoreal concept visualization downstream of checked Blender views/cameras. Check `comfyui.health` first and never let image generation invent unverified structural dimensions.

## IFC
Use as a neutral building data exchange. Validate classes, relationships, properties, units, coordinates, and geometry after export/import.

## GIS and climate tools
Use for site, orientation, surrounding context, access, terrain, solar and environmental inputs. Preserve source, date, coordinate system, and uncertainty.

## Simulation and estimating
Use dedicated engines for daylight, energy, structure, airflow, egress, quantities, and cost. Record inputs, assumptions, software/version, result, and confidence.

For an unfamiliar tool, discover its read, create, modify, query, validate, save-as, undo, and export capabilities before use. If no undo/branching exists, operate only on a copy.
