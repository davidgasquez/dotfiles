# Web

`local__web__search({ query })` asks the conversation’s direct OpenAI or OpenAI Codex model to search. Only the query goes into the new request, not the chat. It uses the same account and counts toward its usage. Returns a short answer and source URLs from the provider.

`local__web__fetch({ url })` reads public HTTP(S) pages without cookies or running page scripts. Defuddle converts HTML to Markdown with its default extractors. These can contact third-party APIs with a page URL or ID. All requests use the same public-address checks, five-redirect limit and 4 MB response cap before and after decompression. Use Chrome for interactive or signed-in pages.

Each call returns up to 40,000 characters. If the result includes `nextOffset`, call `local__web__fetch({ url, offset: nextOffset })` to continue. Offsets count UTF-16 code units in the extracted text starting at zero. Starting at zero always refreshes. For follow-ups, the session reuses up to three recent long pages in memory for up to five minutes; otherwise it fetches again.

Both tools are available to subagents. Toggle them under **Settings → Agent tools → Web**.
