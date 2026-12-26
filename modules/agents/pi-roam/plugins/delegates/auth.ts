// OAuth code and token handling adapted from KthKuang/pi-roam-delegates 0.2.0 (MIT, see LICENSE).
// Never turn a connector credential into a Pi sign-in. Only authenticated MCP requests use it.
import { createHash, randomBytes } from "node:crypto";
import {
  arr,
  bool,
  EpochMs,
  epochNow,
  epochPlus,
  type FacetHost,
  int,
  method,
  nul,
  obj,
  type PiRoamPrincipal,
  type Static,
  str,
  union,
} from "@earendil-works/pi-roam/v1";
import { admitOwner, hashToken, matchesHash, newToken } from "@earendil-works/pi-roam/v1/server";
import { Access, ClientName, Connections } from "./access.ts";
import { delegates } from "./plugin.ts";

const Grant = obj({
  grant: str(),
  client: str(),
  origin: str(),
  access: arr(obj({ hash: str(), expiresAt: EpochMs })),
  refresh: arr(obj({ hash: str(), expiresAt: EpochMs, used: bool() })),
});
type Grant = Static<typeof Grant>;
const Stored = delegates.document("credentials", {
  version: 1,
  persist: true,
  checkpointWhen: () => true,
  schema: obj({ grok: union([str(), nul()]), chatgpt: union([Grant, nul()]) }),
  initial: () => ({ grok: null, chatgpt: null }),
});
const Asked = { client: str(), redirect: str(), challenge: str(), origin: str() };
const Tokens = obj({ access: str(), refresh: str(), seconds: int() });
type Tokens = Static<typeof Tokens>;
export const Auth = delegates.local("auth", {
  version: 1,
  params: {},
  members: {
    connections: Connections,
    connect: method(obj({ name: ClientName }), str()),
    disconnect: method(obj({ name: ClientName })),
    pairing: method(obj({}), bool()),
    authorize: method(obj({ code: str(), ...Asked }), union([str(), nul()])),
    exchange: method(
      obj({ code: str(), client: str(), redirect: str(), verifier: str(), origin: str() }),
      union([Tokens, nul()]),
    ),
    refresh: method(obj({ token: str(), client: str(), origin: str() }), union([Tokens, nul()])),
    authenticate: method(obj({ token: str(), origin: str() }), union([obj({ id: str(), name: ClientName }), nul()])),
  },
});
const PAIRING_MS = 10 * 60_000;
const CODE_MS = 60_000;
const ACCESS_MS = 60 * 60_000;
/** Unused this long, an agent is signed out. */
const REFRESH_MS = 90 * 24 * 60 * 60_000;
/** How long a used refresh token still works: an answer may get lost, and an agent may renew twice at once. */
const RETRY_MS = 60_000;
/** 12 random bytes naming the grant, then 32 secret ones, both base64url. No dot, so never a Roam sign-in's token. */
const ACCESS = /^dla_([A-Za-z0-9_-]{16})[A-Za-z0-9_-]{43}$/;
const REFRESH = /^dlr_([A-Za-z0-9_-]{16})[A-Za-z0-9_-]{43}$/;

/** No I, L, O or U, which are read or typed as others. */
const LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** 60 random bits: too many to guess in ten minutes at any rate, so wrong ones need no counting. */
const newPairingCode = () =>
  [...randomBytes(12)].map((byte, at) => (at > 0 && at % 4 === 0 ? "-" : "") + LETTERS[byte % 32]).join("");
/** A pairing code as typed, as it was made. */
const plain = (code: string) =>
  code
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");

/** Things that work once and soon expire, kept by their secrets' hashes; a restart forgets them. */
class Once<T> {
  readonly #held = new Map<string, { readonly value: T; readonly expiresAt: EpochMs }>();
  readonly #ms: number;
  constructor(ms: number) {
    this.#ms = ms;
  }
  add(secret: string, value: T): void {
    this.#held.set(hashToken(secret), { value, expiresAt: epochPlus(epochNow(), this.#ms) });
  }
  take(secret: string): T | undefined {
    this.#prune();
    const hash = hashToken(secret);
    const found = this.#held.get(hash);
    this.#held.delete(hash);
    return found?.value;
  }
  clear(): void {
    this.#held.clear();
  }
  get waiting(): boolean {
    this.#prune();
    return this.#held.size > 0;
  }
  #prune(): void {
    for (const [hash, { expiresAt }] of this.#held) if (expiresAt <= epochNow()) this.#held.delete(hash);
  }
}

/** Adds a new pair of tokens to `grant` and drops the expired ones. */
function issue(grant: Grant): Tokens {
  const now = epochNow();
  const access = `dla_${grant.grant}${newToken()}`;
  const refresh = `dlr_${grant.grant}${newToken()}`;
  grant.access = grant.access.filter(({ expiresAt }) => expiresAt > now);
  grant.access.push({ hash: hashToken(access), expiresAt: epochPlus(now, ACCESS_MS) });
  grant.refresh = grant.refresh.filter(({ expiresAt }) => expiresAt > now);
  grant.refresh.push({ hash: hashToken(refresh), expiresAt: epochPlus(now, REFRESH_MS), used: false });
  return { access, refresh, seconds: ACCESS_MS / 1000 };
}

export function serveAuth(host: FacetHost<PiRoamPrincipal>) {
  host.serve(Auth, (_params, self) => {
    const stored = self.document(Stored);
    const pairing = new Once<true>(PAIRING_MS);
    const codes = new Once<{ client: string; redirect: string; challenge: string; origin: string }>(CODE_MS);
    function forgetCodes() {
      pairing.clear();
      codes.clear();
    }
    return {
      connections: self.derive([stored], ([state]) => ({ grok: !!state.grok, chatgpt: !!state.chatgpt })),
      connect: async ({ name }, ctx) => {
        if (name === "Grok Bot") {
          const token = `dlg_${newToken()}`;
          await stored.change(draft => {
            draft.grok = hashToken(token);
          }, ctx);
          return token;
        }
        forgetCodes();
        const code = newPairingCode();
        pairing.add(plain(code), true);
        return code;
      },
      disconnect: async ({ name }, ctx) => {
        if (name === "ChatGPT") forgetCodes();
        await stored.change(draft => {
          if (name === "ChatGPT") draft.chatgpt = null;
          else draft.grok = null;
        }, ctx);
        return null;
      },
      pairing: async () => pairing.waiting,
      authorize: async ({ code, ...asked }) => {
        if (!pairing.take(plain(code))) return null;
        const next = newToken();
        codes.add(next, asked);
        return next;
      },
      exchange: async ({ code, client, redirect, verifier, origin }, ctx) => {
        const asked = codes.take(code);
        if (!asked || asked.client !== client || asked.origin !== origin || asked.redirect !== redirect) return null;
        if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return null;
        if (createHash("sha256").update(verifier).digest("base64url") !== asked.challenge) return null;
        return stored.change(draft => {
          const grant: Grant = { grant: newToken(12), client, origin, access: [], refresh: [] };
          const tokens = issue(grant);
          draft.chatgpt = grant;
          return tokens;
        }, ctx);
      },
      refresh: async ({ token, client, origin }, ctx) => {
        const named = REFRESH.exec(token)?.[1];
        if (!named) return null;
        return stored.change(draft => {
          const grant = draft.chatgpt;
          if (!grant || grant.grant !== named || grant.client !== client || grant.origin !== origin) return null;
          const now = epochNow();
          const held = grant.refresh.find(each => each.expiresAt > now && matchesHash(token, each.hash));
          if (!held) {
            draft.chatgpt = null;
            return null;
          }
          if (!held.used) {
            held.used = true;
            const until = epochPlus(now, RETRY_MS);
            for (const each of grant.refresh) if (each.expiresAt > until) each.expiresAt = until;
          }
          return issue(grant);
        }, ctx);
      },
      authenticate: async ({ token, origin }) => {
        const { grok, chatgpt } = stored.value;
        if (grok && token.startsWith("dlg_") && matchesHash(token, grok)) return { id: "grok", name: "Grok Bot" };
        if (!chatgpt || chatgpt.origin !== origin || ACCESS.exec(token)?.[1] !== chatgpt.grant) return null;
        if (!chatgpt.access.some(each => each.expiresAt > epochNow() && matchesHash(token, each.hash))) return null;
        return { id: "chatgpt", name: "ChatGPT" };
      },
    };
  });
  host.serve(
    Access,
    (_params, _principal, _admitted, self) => {
      const auth = self.get(Auth, {});
      return {
        connections: auth.connections,
        connect: (args, ctx) => auth.connect(args, ctx),
        disconnect: (args, ctx) => auth.disconnect(args, ctx),
      };
    },
    { admit: admitOwner },
  );
}
