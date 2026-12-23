---
name: produce-video
description: Make a short narrated technical video with code-driven animation and sound timed to speech, following Kit Langton’s workflow.
disable-model-invocation: true
---

Start with [Psychopomp’s production skill](https://github.com/kitlangton/psychopomp/blob/main/.agents/skills/psychopomp/SKILL.md). Read upstream guides as needed; don’t vendor them.

1. **Story.** Find a story worth telling in the source. See [Kit on timing](https://x.com/kitlangton/status/2128243598760284608) and the [BLOOD film](https://x.com/kitlangton/status/2135472599459320165) ([source](https://github.com/anomalyco/blood)).
2. **Voice first.** Default to local [Kokoro](https://github.com/thewh1teagle/kokoro-onnx) `am_michael`. Save word timings. See [recording](https://x.com/kitlangton/status/1996939900092829763), [voice options](https://x.com/kitlangton/status/2106841520305475647), [alignment](https://x.com/kitlangton/status/1995942495474385149) and [ElevenLabs](https://elevenlabs.io/docs).
3. **Animate.** Cue motion and sound to spoken words. See [Psychopomp](https://github.com/kitlangton/psychopomp), [motion guide](https://github.com/kitlangton/psychopomp/blob/main/.agents/skills/explainer-motion/SKILL.md), [Effect Institute](https://github.com/kitlangton/effect-institute) or [Baku](https://github.com/anomalyco/baku) for [3D](https://x.com/kitlangton/status/2095960971348959525).
4. **Review.** Inspect a contact sheet, check audio sync, then deliver the MP4 and editable source.
