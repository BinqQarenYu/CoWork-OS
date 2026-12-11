---
name: architecture-design
description: "Orchestrate an architectural concept workflow across Rhino, Blender, and ComfyUI connectors."
version: "1.0.0"
metadata:
  author: CoWork OS Contributors <info@coworkosapp.com>
---

# Architecture Design

## Purpose

Orchestrate architectural concept design from brief and references through Rhino massing, Blender rendering, and ComfyUI photoreal output.

## Routing

- Use when: The user asks to design, model, render, or iterate an architectural concept, floor plan, house, building massing, site plan, facade, or photoreal architecture visualization.
- Do not use when: The user only wants a high-level written strategy, a building-code/legal opinion, or structural/MEP engineering certification.
- Outputs: Project manifest, Rhino model outputs, Blender scene/render outputs, ComfyUI images, decisions, warnings, and next-step checklist.
- Success criteria: The workflow uses connector evidence for every claimed app action, keeps artifacts in a workspace project folder, and asks for approval before destructive changes or long-running renders.

## Workflow

1. Run the **Architect Cognitive Agent** reasoning loop (`architect-cognitive-agent` skill) before calling modeling or rendering tools:
   - Separate what is **observed**, **inferred**, **assumed**, **unknown**, and **verified** from the user's sketch/brief/site references.
   - Initialize `.cowork/architecture-projects/<project-id>/` (`COWORK_ARCH_PROJECT_ROOT`) with `brief.json`, `manifest.json`, `design-state.json`, and `experience-log.json`.
   - If key architectural decisions (use, orientation, access, program, constraints) remain ambiguous, ask the **single highest-value architectural question** (`impact x uncertainty x risk - user burden`) before committing to geometry.
   - Form at least two competing **architectural hypotheses** (explicitly stating assumptions, design intent, expected gains, risks, affected object IDs, and confidence) and select the hypothesis to prototype.
2. Check connector readiness before invoking app actions:
   - `mcp_blender.health` (`http://127.0.0.1:17642` — scene, materials, cameras, lighting, Cycles/Eevee renders, save)
   - `mcp_get_addon_status` / `mcp_get_scene_info` (`BlenderMCP` v2.0.0 `localhost:9876` — live `bpy` geometry creation, inspection, `mcp_look` multi-angle/viewport capture, Poly Haven via `mcp_search_assets`/`mcp_import_asset`)
   - `mcp_rhino.health` (optional if Rhino is installed)
   - `mcp_comfyui.health` (optional if ComfyUI is running)
   Follow the 9-step safe tool sequence (`inspect -> plan -> duplicate/branch -> smallest testable change -> query geometry/properties -> check -> compare vs baseline -> keep/revise/revert -> save new version`).
   Default to **metric millimeters (`mm`)**: keep Blender `unit_settings.system = 'METRIC'`, `length_unit = 'MILLIMETERS'`, `scale_length = 1.0` (1 BU = 1 m; convert `mm / 1000.0` in `bpy`).
3. **Blender-first geometry creation (when Rhino is not installed):**
   - Initialize the scene in millimeters with `mcp_blender.create_scene` (or inspect/open an existing `.blend`).
   - Create and iterate architectural massing, walls, floor slabs, openings, stairs, and roofs directly in Blender 5.3 via `mcp_execute_blender_code`, inspect object counts/dimensions via `mcp_get_scene_info` (or `bpy` queries), and visually verify proportions via `mcp_look` (`mode="viewport"` or `"angles"`).
   - If Rhino *is* available, use Rhino for site references, terrain/setbacks, massing, plans, validation, and export to Blender, then import with `mcp_blender.import_model`.
4. Use the `Blender` bridge (`17642`) to assign materials (`mcp_blender.create_material`, `mcp_blender.assign_materials_by_layer`), configure sun/sky lighting (`mcp_blender.setup_lighting`) and cameras (`mcp_blender.setup_camera`), set render engine (`CYCLES` or `BLENDER_EEVEE` on Blender 5.x), render views (`mcp_blender.render_view`, `mcp_blender.capture_viewport`), and save versioned scenes (`mcp_blender.save_scene`).
5. If ComfyUI is available, submit the chosen render plus prompt context through the photoreal workflow, monitor status, and collect outputs.
6. Update `manifest.json`, `design-state.json`, and `experience-log.json` after every successful stage with file paths, tool results, warnings, lessons, and pending decisions.
7. Use computer-use tools only as a fallback for native UI actions that have no connector/tool path.

## Safety Rules

- Never claim Rhino, Blender, or ComfyUI completed a step without a tool result or saved artifact.
- Keep all generated files in the project folder; connector file arguments are rejected if they resolve outside `COWORK_ARCH_PROJECT_ROOT`.
- Copy imported user assets into the project folder before mutation.
- Ask for confirmation before overwriting source CAD files, deleting generated assets, or starting expensive/long renders.
- Treat the result as concept design unless a licensed professional validates code, structure, accessibility, and MEP requirements.

## Artifact Layout

```text
.cowork/architecture-projects/<project-id>/
  brief.json
  manifest.json
  design-state.json
  experience-log.json
  references/
  site/
  rhino/
  blender/
  comfyui/
  renders/
  exports/
  report.md
```

## Connector Notes

- `BlenderMCP` (`uvx blender-mcp` v2.0.0, `localhost:9876`) provides live `bpy` geometry creation, scene inspection (`mcp_get_scene_info`), multi-angle/viewport visual checks (`mcp_look`), and asset search/import (`mcp_search_assets`, `mcp_import_asset`) in Blender 5.3.
- `Blender` connector (`connectors/blender-mcp`, `BLENDER_MCP_BRIDGE_URL` default `http://127.0.0.1:17642`) requires `COWORK_ARCH_PROJECT_ROOT` and pairs with `cowork_blender_bridge.py` in Blender 5.3 (metric `mm`, `CYCLES` / `BLENDER_EEVEE`).
- Rhino connector (optional) expects `COWORK_ARCH_PROJECT_ROOT` and a localhost Rhino bridge configured by `RHINO_MCP_BRIDGE_URL`.
- ComfyUI connector (optional) expects `COWORK_ARCH_PROJECT_ROOT` and uses `COMFYUI_BASE_URL`, defaulting to `http://127.0.0.1:8188`.
- If any connector is missing, provide setup steps and continue with the available stages only.
