---
name: git
description: Apply Git and GitHub conventions when working with changes, commits, branches, pull requests, reviews, or issues.
disable-model-invocation: true
---

# Git

- Use non-interactive commands and `gh` for GitHub operations, including PRs, reviews, issues, and search.
- Use simple, descriptive branch names (`fix-async-stream`, `add-users-model`).

## Commits

- Keep commits atomic, staging only relevant changes and splitting independent changes into separate commits.
- Use `git commit -m "<emoji> <description>"` with an imperative subject under 72 characters, no explicit scope, and no trailing period (`🐛 Fix upsert logic`).
- Report the resulting commits.

## PR

- Use a short, emoji-prefixed title (`🚀 Deploy new users flow`).
- Keep the body concise and describe the changes, with no summary header or validation section.
