// The page an agent opens in the owner's browser to sign in, outside Roam's own page: plain HTML, no script.
import { type HttpRequest, type HttpResponse, OAUTH_PAGE_STYLE } from "@earendil-works/pi-roam/v1/server";
import { type Client } from "./client.ts";

const STYLE = `${OAUTH_PAGE_STYLE}
    main { max-width: 420px; }
    form { width: 100%; margin-top: 24px; display: flex; flex-direction: column; gap: 12px; text-align: start; }
    label { font-size: 14px; font-weight: 600; }
    input, button { font: inherit; width: 100%; min-height: 44px; padding: 8px 12px; border-radius: 8px; }
    input { border: 1px solid var(--text-dim); background: transparent; color: var(--text); font-family: var(--font-mono); font-size: 16px; }
    button { border: 1px solid var(--text); background: var(--text); color: var(--page-bg); font-weight: 600; cursor: pointer; }
    button[value="cancel"] { background: transparent; color: var(--text); }
    strong { color: var(--text); overflow-wrap: anywhere; }
    p + p { margin-top: 12px; }
    #wrong { color: var(--text); font-weight: 600; }
`;

const escaped = (text: string) => text.replace(/[&<>"']/g, sign => `&#${sign.charCodeAt(0)};`);

/** `body` is HTML. */
const page = ({ nonce }: HttpRequest, status: number, heading: string, body: string): HttpResponse => ({
  kind: "html",
  status,
  headers: {
    // No form-action: browsers hold the answer's redirect to it too, and that leads on to the agent's site.
    "Content-Security-Policy": `default-src 'none'; style-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`,
    // Roam's default, no-referrer, makes browsers post the form with the origin "null", which Roam refuses.
    "Referrer-Policy": "same-origin",
  },
  body: `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escaped(heading)}</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
<main>
<h1>${escaped(heading)}</h1>
${body}
</main>
</body>
</html>`,
});

export const notePage = (request: HttpRequest, heading: string, text: string): HttpResponse =>
  page(request, 400, heading, `<p>${escaped(text)}</p>`);

/** Asks for the code. The hosts are what is known of `client`; its name is only what it says. */
export function signInPage(request: HttpRequest, client: Client, redirect: string, wrong: boolean): HttpResponse {
  const host = new URL(client.id).host;
  const returns = `It returns to <strong>${escaped(new URL(redirect).host)}</strong>.`;
  return page(
    request,
    wrong ? 400 : 200,
    `Connect ${host} to Pi?`,
    `<p>An agent from <strong>${escaped(host)}</strong> that calls itself “${escaped(client.name)}” asks to work in this Pi. ${returns}</p>
<p>Only continue if you requested this. ChatGPT will be able to start agents with access to your files and shell.</p>
<form method="post">
<label for="code">Code from Settings → This Pi → Delegates</label>
<input id="code" name="code" required autofocus autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX"${wrong ? ' aria-invalid="true" aria-describedby="wrong"' : ""}>
${wrong ? '<p id="wrong" role="alert">That code is wrong or no longer valid. Codes work once, for 10 minutes.</p>' : ""}
<button>Connect</button>
<button name="answer" value="cancel" formnovalidate>Cancel</button>
</form>`,
  );
}
