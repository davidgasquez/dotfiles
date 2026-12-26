# OpenAI Codex

On supported **OpenAI Codex** models, agents and subagents request Fast mode (`service_tier: priority`). Fast can use more of your plan than Standard. Explicit service tiers win. The plugin leaves other providers, proxies and background utilities alone.

The flake lets pi-ai price the tier in the final Codex request. When Codex omits the response tier or reports `default`, pi-ai uses the requested Priority or Flex rate. Other reported tiers take precedence. These costs are estimates, not measured plan usage.

## Persistent reasoning

Choose **GPT-6.3 Astra** under **OpenAI Codex** on New or in a main chat between turns. Press **Ctrl+K**, type `persistent` and select **Persistent reasoning…**, or choose **persistent** after **max** in the thinking menu. The cost confirmation focuses Cancel; press **Tab**, then **Enter** to enable.

Astra can work for **up to 24 hours per turn**, potentially consuming substantial plan usage. This is not a background job or a guarantee of uninterrupted runtime. On New, the choice applies from the first message of that chat only. It stays on for that conversation and provider until you disable it, choose a fixed thinking level, or change models or accounts. Subagents keep their own thinking levels.

As in [Codex](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/openai_models/reasoning_effort.rs), persistent maps to wire effort `disabled`. The worker removes competing effort changes from `configuration_update` items and adds a request-only time reminder. Tool rounds, retries and compaction keep the original turn's deadline. At the cutoff, the worker aborts inference and refuses new tool rounds. It doesn't stop tools already running.

The flake's `composer-thinking.patch` adds the optional `pi.providers.thinking-mode` slot to Pi Roam’s built-in composers and menus. The plugin contributes the Astra option and shares Codex Astra eligibility with Voice. Changes to the patch require a rebuild and Pi Roam restart; plugin edits alone use Apply. Test with `modules/agents/pi-roam/check-plugins.sh` against the flake’s SDK. Set `PI_ROAM_BROWSER_TESTS=1` and `CHROMIUM_BIN` to include the desktop and phone test with a mock Codex endpoint. Tests use no API credits.
