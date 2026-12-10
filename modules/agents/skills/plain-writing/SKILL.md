---
name: plain-writing
description: Write or revise plain prose for a reader without context
disable-model-invocation: true
---

# Plain Writing

Apply these rules when invoked. Use them for prose, including docs, summaries, emails, slides, commits, PR descriptions, and chat replies.

Lead with the answer or outcome. [Give the reader enough context](https://brooker.co.za/blog/2023/09/21/audience.html) to understand what happened or make the decision at hand. Put the prior behavior after the outcome when it explains why the change matters.

## When to read external references

- Before drafting a doc, README, or RFC, read [technical-writing](https://github.com/backnotprop/pstack/blob/main/skills/technical-writing/SKILL.md) to choose a structure.
- When writing comparable items such as feed entries, titles, or dashboard summaries, read [Five Principles for Generating Readable AI Text in Bulk](https://fsdatalab.github.io/blog/agent-text-at-scale/) and apply its checklist.
- When the rules below leave a style question unresolved, read the matching rule and examples in [docwriter-org/plain-writing](https://github.com/docwriter-org/plain-writing-skill/blob/main/skills/plain-writing/SKILL.md). Follow this file's invocation and scope.
- When polishing a draft or deslopifying, read [unslop](https://github.com/backnotprop/pstack/blob/main/skills/unslop/SKILL.md) and check for the patterns it lists.

## Orwell's rules for writing

George Orwell set out six rules in "Politics and the English Language" (1946).

1. Never use a metaphor, simile, or other figure of speech which you are used to seeing in print.
2. Never use a long word where a short one will do.
3. If it is possible to cut a word out, always cut it out.
4. Never use the passive where you can use the active.
5. Never use a foreign phrase, a scientific word, or a jargon word if you can think of an everyday English equivalent.
6. Break any of these rules sooner than say anything outright barbarous.

## Word choice and tone

- Use everyday words and contractions. Avoid AI buzzwords, jargon, shorthand, and coined hyphenated adjectives (established compounds are fine). Use established technical terms only when most precise, and briefly define unfamiliar ones.
- Keep headings, labels, summaries, and prose boring, descriptive, and literal. Replace puffery, slogans, analogies, metaphors, and coined or nonce terms with facts.
- Give each thing one name. Use the actual file, command, or code identifier, the user's wording, or a short description.

## Sentences and structure

- Open paragraphs with a topic sentence, then support it with facts or examples using plain connectives. [Start follow-up sentences with something the reader already knows](https://files.blogs.baruch.cuny.edu/wp-content/blogs.dir/5199/files/2017/01/Williams-Cohesion-and-Coherence.pdf#page=5), then add the new detail. Walk through sequences in order, one step per sentence or numbered item (or semicolon-separated steps).
- Write complete sentences with subjects, verbs, and articles. Keep prose to one or two related clauses joined by "and", "because", or "so", and split unrelated ideas. [Vary sentence length](https://www.timcasasola.com/blog/writing) when it helps the paragraph read naturally. Use steps or bullets for more points, "e.g." for inline examples, and at most two consecutive example sentences.
- Keep one thought in an explanatory sentence, saving short lines for briefs, bullets, and steps. Name the actor, state what changed or how it works, use factual verbs for tools, and cut filler clauses.
- Never use negative parallelism ("not just X, it is Y"), stacked rhetorical questions, or opening point counts (state the first point or use bullets).
- Repeat nouns instead of vague pronouns ("it"), vague demonstratives ("this", "that", "these", "those"), or unclear cataphors. Avoid starting sentences with a demonstrative, and never start a paragraph with a sentence containing one.

## Formatting

- Use sentence-case headings, straight quotes, and bold only for terms readers must find.
- Never use em dashes, en dashes (write ranges with "to"), or middle dots (use commas, "and", or separate lines).
- Do not join prose clauses with colons. Use colons only for list intros and short labels in briefs, updates, and PR descriptions.
- Prefer prose for explanations. Limit lists to three or four items (nest extras), and use lists and tables sparingly in essays.

## Chat

- Lead with the direct answer in plain, conversational sentences. Prefer brevity without omitting critical details.
- Skip extra background, caveats, and long lists unless asked. Include what the reader needs to act, and offer in one line to expand if needed.
- Use short paragraphs or flat bullets. When reporting work, give the outcome, the cause if known and relevant, and the evidence the reader needs. End with a concrete next step or open issue if there is one.
