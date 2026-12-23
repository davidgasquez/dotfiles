# OpenAI

Across Pi Roam projects, agent and subagent requests to the direct OpenAI Responses API (API key or ChatGPT sign-in) request [Fast mode](https://developers.openai.com/api/docs/guides/priority-processing/) (`service_tier: priority`) on [supported models](https://developers.openai.com/api/docs/pricing/), and low text verbosity on those GPT-5/6 models. Fast costs more than Standard or consumes more plan usage. Explicit model overrides win. This does not change OpenAI project settings, proxies, or background utilities.

In a GPT-6.3 Astra main chat, open the composer’s **Thinking level** menu between turns, choose **persistent** after **max**, and confirm. This opts that conversation and provider into [persistent reasoning](https://developers.openai.com/api/docs/guides/persistent-reasoning/) until switched off. Instead of the displayed fixed effort, Astra can work for up to 24 hours per turn, potentially at substantial cost. This is not a background job or a guarantee of uninterrupted runtime. No automatic renewals. Choose any fixed level in that menu to leave persistent mode.

The worker keeps `store: false` and uses the hosted clock. Pi's request hook cannot see hosted timing items, so a one-request adapter attaches pi-ai's stream observer to the session's held provider. Only timing items are added to assistant history; pi-ai already replays encrypted reasoning, phases and function calls. Recheck replay and the [Codex model catalog](https://github.com/openai/codex/blob/main/codex-rs/models-manager/models.json) when updating Pi Roam.

Run `npm test` and `npm run check` here. Set `PI_ROAM_BROWSER_TESTS=1` and `CHROMIUM_BIN` to include the desktop and phone picker test. Tests use no API credits.
