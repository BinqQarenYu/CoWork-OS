# Blender MCP Connector

Local MCP connector for driving Blender through a localhost Blender bridge.

The connector defaults to `http://127.0.0.1:17642`. Override with:

```sh
COWORK_ARCH_PROJECT_ROOT=/path/to/project
BLENDER_MCP_BRIDGE_URL=http://127.0.0.1:17642
BLENDER_MCP_BRIDGE_TIMEOUT_MS=120000
```

The Blender bridge should expose JSON endpoints matching the tool names after
the `blender.` prefix, for example `POST /import_model` and `POST /render_view`.

Only localhost bridge URLs are accepted. File and directory arguments must
resolve inside `COWORK_ARCH_PROJECT_ROOT` or `COWORK_WORKSPACE_ROOT`; paths
outside that root and URL-style paths are rejected before they reach the bridge.

## Blender 5.3+ Addon & Dual-MCP Workflow

- **Shipped Bridge Addon**: `connectors/blender-mcp/blender-addon/cowork_blender_bridge.py`
  installs into Blender 4.x / 5.3+ (`Edit > Preferences > Add-ons > Install from Disk...`),
  auto-starts on `http://127.0.0.1:17642`, defaults new scenes to **metric millimeters (`mm`)**
  with `scale_length = 1.0`, and supports both `CYCLES` and `BLENDER_EEVEE` (`BLENDER_EEVEE_NEXT`
  automatically normalizes to `BLENDER_EEVEE` on Blender 5.x).
- **Pairing with `BlenderMCP` (`uvx blender-mcp`, port `9876`)**: Use `BlenderMCP` for live
  `bpy` 3D geometry creation, scene/object inspection, viewport screenshots, and Poly Haven assets,
  and this `Blender` connector (`17642`) for project-confined scene creation/open/import,
  layer materials, cameras, lighting, renders, and scene saves.
