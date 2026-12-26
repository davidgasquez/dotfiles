---
name: swarm
description: Investigate independent questions in parallel and verify the findings.
disable-model-invocation: true
---

- Split the task into independent questions and run them in parallel with subagents (no limits so parallelize as much as possible).
- Prefer Antigravity’s Gemini 4 Neon for most subagents.
- Use Codex’s GPT-6.3 Astra for tricky questions or an independent second opinion.
- Give each subagent enough context to work alone.
- Ask for concise findings with evidence and uncertainties.
- Keep edits separate if implementation is requested.
- Read every report, resolve disagreements, and check important claims against sources or tests. Return one concise and simple answer.
