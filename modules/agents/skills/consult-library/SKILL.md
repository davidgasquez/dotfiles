---
name: consult-library
description: Query a large curated set of resources semantically.
disable-model-invocation: true
---

Search `/home/david/projects/library` to answer the user's question from curated local notes and resources.

- Inspect `/home/david/projects/library/.qmd/index.yml` to see the available collections, and use `rg` and/or `qmd` (run from `/home/david/projects/library` so it uses the local index) as best fits the query.
- Read full matching documents before drawing conclusions.
- Treat Handbook notes as the preferred synthesis, and follow external links when they carry the primary detail.
- Respond concisely with the most relevant findings. Cite actual file paths or descriptive Markdown URLs rather than QMD document IDs or line ranges.
- If the library has no strong match, say so explicitly.
