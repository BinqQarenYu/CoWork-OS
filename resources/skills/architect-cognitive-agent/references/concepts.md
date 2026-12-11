# Evolving Architectural Concepts

Treat abstract words as versioned working concepts, not universal facts.

## Improvement
A change is an improvement when it creates a meaningful contextual benefit, passes mandatory constraints, and introduces no unacceptable harm. Compare vectors before aggregation: function, experience, beauty, climate, technical feasibility, buildability, cost, maintenance, safety, and user preference.

## Better
"Better" always means better for a named purpose, user, context, priority set, and evidence base.

## Best
Use only for the best-supported candidate among tested alternatives under current constraints. State uncertainty and unexplored alternatives.

## Beauty
Build judgment from research priors, project context, agent experience, and user preference. Examine proportion, hierarchy, rhythm, balance, coherence, materiality, light, context, character, and intended emotion. Prefer comparative judgment over unsupported absolute scores.

## Proportion
Evaluate width:length:height, human scale, element-to-whole relationships, solid:void, opening:wall, rhythm, hierarchy, and viewing distance.

## Mistake
A decision, assumption, omission, or action that caused significant avoidable harm relative to information reasonably available at that time. Distinguish perception, assumption, questioning, functional, technical, environmental, cost, aesthetic, coordination, prediction, process, and confidence mistakes.

Update concept definitions only from multiple relevant experiences or strong verified evidence. Preserve version history, exceptions, scope, counterexamples, and confidence.

## Quantify & Redefine Concepts
- Translate every subjective architectural word (e.g., *spacious*, *bright*, *cozy*, *modern*, *balanced*) into **measurable targets** in `spatial_lexicon.json` (metric `mm` concept-design heuristics):
  - **Dimensions:** `accessible` (door/corridor clear width `>= 900 mm`, head height `>= 2100 mm`), `habitable` (ceiling `>= 2700 mm`, room width `>= 2400 mm`), `climbable` (riser `<= 180 mm`, tread `>= 280 mm`, width `>= 900 mm`).
  - **Proportion:** `well-proportioned` (aspect ratio `1:1.0` to `1:1.62`), `sheltered` (eave overhang `20-35%` of wall height / `600-1100 mm`), `daylit` (window-to-wall ratio `15-30%`).
  - **Proximity:** `supported` (vertical gap `<= 5 mm`, `>= 50%` XY overlap), `proximate` (`<= 150 mm` threshold / `<= 1500 mm` open zone), `buffered` (`>= 2000 mm` sleeping-to-utility separation).
- After each empirical Blender check (`spatial_critic.py` + `mcp_look`), if the measured result disagrees with the intended experience, **redefine and re-quantify** the concept in `spatial_lexicon.json` and `experience-log.json` before the next build loop.
