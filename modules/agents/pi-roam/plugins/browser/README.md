# Chrome

Control your signed-in Google Chrome on this NixOS desktop. Requires a single-user Pi, Work on This device, and the [Playwright Extension](https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm) installed in Chrome's Default profile. Home Manager supplies Playwright Core separately from Pi's facet bundle.

Turn on **Chrome** in Plugins. In Pi’s Settings → Agent tools → Chrome, each tool can be disabled or overridden for a place.

For automatic pairing, open Playwright Extension → Manage clients, copy the token line and paste it into **Automatic connection** in Pi’s Chrome settings. Choose **Save token**. Only the owner can do this. Pi encrypts it in its Secrets vault and will not display it again. Keep Chrome running. Each session starts with a new background tab without an approval prompt.

Drag tabs into or out of the Pi group to share or revoke. Disconnect in the extension to stop control immediately. Idle connections expire after 15 minutes. Pi closes its own temporary tabs on disconnect, including idle expiry. Tabs you shared stay open. Drag a Pi tab out of the group to keep it. If Chrome revokes access, Pi cannot close those tabs. Replacing or removing the saved token disconnects active Pi connections. Without a saved token Pi stops before opening Chrome; it never falls back to asking for approval. **Rotate token** in the extension invalidates the old token for all future clients. Never paste tokens in chat.

Automatic pairing applies wherever Chrome tools are enabled. Playwright passes the token in an extension URL to a short-lived Chrome launcher; local process monitors can see it. Use only on a trusted device.

Only the main agent gets `david__browser__tools`: `connect` lists shared pages; `inspect` reads a bounded snapshot; `act` consumes one snapshot and returns tabs; `screenshot` captures the masked viewport; `disconnect` closes Pi’s tabs and releases control. After any action inspect again. Complete sign-in, MFA, CAPTCHAs and payment steps yourself.

Treat this as access to your accounts. Groups limit tab targeting, not browser-wide authority. The extension and local helper are trusted. Web content and images can include private information and may reach the model and transcript. Input masking is best effort. No profile copying, cookie export or remote debugging flag is needed.

## Validation

Run `modules/agents/pi-roam/check-plugins.sh` from the repository root. Set `PI_ROAM_BROWSER_TESTS=1` to exercise the settings page. To exercise the extension as well, set `CHROMIUM_BIN` to the absolute path of Chromium (not branded Chrome) and `PLAYWRIGHT_EXTENSION_DIR` to the unpacked official extension directory. This uses a disposable profile and a local fixture, not your personal Chrome. Tested with Playwright Core 1.66.1, Chromium 159 and extension 0.7.0.
