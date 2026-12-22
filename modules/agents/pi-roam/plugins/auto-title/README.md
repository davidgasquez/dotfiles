# Auto Title

Give new Pi Roam sessions a short title in the background. No changes to the agent's prompt, chat or tools.

When the main agent starts its first request, the worker queues one independent title request using the session's active model and provider. This can use paid tokens. Only the first 1,200 UTF-16 units of typed text go into the title prompt, not expanded files, images, chat digests or assistant replies. The request asks for 3–6 words in the original language, limits output to 256 tokens and times out after 20 seconds.

The worker waits up to three seconds for Pi Roam's default first-message name and checks it again before renaming. As with Pi Roam's own renaming, the check and write aren't atomic. A title already changed to something else, a failed request, or an invalid result leaves the current name alone. No backfill on restart or install. A worker restart during generation can leave the default name in place.

## Use

Pi Roam discovers this folder at `~/.config/pi/plugins/auto-title/`. No separate installation is needed. Enable or disable **Auto Title** on the Plugins page. After editing, review pending changes and choose **Apply**. See the [plugin directory guide](../README.md).

## Development

Node 26.15.1 or later. Run `npm install --ignore-scripts`, `npm run check`, and `npm test`. Tests include an isolated Pi Roam server with a real session worker and a scripted model; no provider credentials are needed.
