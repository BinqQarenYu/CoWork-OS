# Autonomous Design Loop (Architect + Blender Draftsman)

Goal: the Building Architect continuously creates architecture and interior
ideas (for example overnight) using local Ollama models, while a Blender
draftsman role executes geometry, materials, lighting, and renders. The user
reviews a morning gallery and rates ideas; ratings become taste memory.

## Roles

- **Architect** owns concept and judgment: ideation, the design spec,
  climate/style reasoning, critique, revision decisions, taste memory.
  It never edits raw geometry and never publishes or deletes without approval.
- **Draftsman** (Blender expert; may be the Coder agent pinned to a local
  Ollama model) owns craft: parametric templates, materials, lighting rigs,
  camera composition, render execution, and technical QA. It never changes
  the concept, program, or zoning.

## Handoff contract

1. Architect writes a validated design spec (JSON): one-sentence concept,
   template family (`villa`, `apartment_interior`, `cafe_interior`,
   `pavilion`), climate moves, space/zones (shares sum to 100), envelope,
   material palette, furniture, lighting, cameras, render settings, and
   constraints. Invalid specs are repaired once, then discarded.
2. Draftsman builds from the template family in small micro-steps
   (scene -> structure -> openings -> materials -> camera/daylight ->
   look/render critique -> save versioned .blend), checkpointing before the
   build and before each revision, and returns evidence: file paths, object
   counts, dimensions, warnings.
3. Architect critiques renders against the rubric (matches concept,
   composition, lighting, material coherence, spatial clarity) using
   measurable targets from `concepts.md`, and may revise the spec at most
   twice per idea. Trade-offs stay visible; no single hidden score.
4. Gallery entry = spec + .blend + renders + critique. The user's rating
   (`more_like_this`, comment) is written back into the spec and the
   experience log, and steers future briefs.

## Cadence and guardrails

- Default cadence: generate 3 briefs, build and preview-render each, revise
  only the best. Theme rotation plus a novelty check against past ideas
  prevents repetition.
- Local-first: Ollama text/code model for specs and bpy micro-steps, vision
  model for critique, embeddings for taste/novelty memory. No cloud spend
  without explicit approval.
- Resource guardrails: GPU/CPU and temperature limits, disk quota, per-idea
  time budget, pause while the user is actively using the machine, preview
  renders by default. Final-quality long renders, publishing, and deleting
  always wait for user approval.
- Freeform bpy is off by default; when enabled it runs sandboxed, headless,
  with a timeout and filesystem access confined to the project folder.
- Every claim of a completed build/render needs tool evidence in
  `manifest.json`. If a bridge is offline, save the spec and a tool-neutral
  action plan instead of pretending execution happened.
