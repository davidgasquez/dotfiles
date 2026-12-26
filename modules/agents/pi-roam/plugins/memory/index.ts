import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { invalid, type SessionId } from "@earendil-works/pi-roam/v1";
import type { Hits, List, Page, Read, Search, Thread, Threads } from "./own.ts";

// Pi owns migrations. Never open a writable handle or retain a connection.
export type Format = 1 | 2;
export function withIndex<T>(file: string, run: (db: DatabaseSync, format: Format) => T): T {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    const format = db.prepare("PRAGMA user_version").get()?.user_version;
    if (format !== 1 && format !== 2) throw Error("Unsupported Pi search index format");
    return run(db, format);
  } finally { db.close(); }
}

type Allowed = ReadonlyMap<SessionId, Thread>;

// Format 2 stores CJK token boundaries and a searchable gap at real punctuation/space.
// Keep in sync with pi.search's message-query.ts (not part of its public API).
const boundary = "\u001f";
const gap = "\ue000gap\ue000";
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u30fc\uff70]/u.source;
const adjacent = new RegExp(String.raw`(?<=${cjk})(?=[\p{L}\p{N}])|(?<=[\p{L}\p{N}\p{M}])(?=${cjk})`, "gu");
const separated = new RegExp(String.raw`(?<=${cjk})(?=\p{M}*[^\p{L}\p{N}\p{M}][^\p{L}\p{N}]*${cjk})`, "gu");

// Strip index-only tokens before computing match positions or continuation offsets.
function plain(sql: string, format: Format) {
  return format === 2 ? `replace(replace(${sql}, '${gap}', ''), '${boundary}', '')` : sql;
}

// Match Pi's history search: every term is a literal phrase, only a bare trailing * is special.
function expression(query: string, format: Format) {
  const terms: string[] = [];
  for (const [, quoted, bare] of query.matchAll(/"([^"]*)"|(\S+)/gu)) {
    const prefix = bare?.endsWith("*");
    const term = quoted ?? (prefix ? bare.slice(0, -1) : bare);
    const words = format === 2
      ? term.replace(separated, boundary + gap).replace(adjacent, boundary).match(/[\p{L}\p{N}\p{M}\p{Co}_]+/gu)
      : term.match(/[\p{L}\p{N}\p{M}]+/gu);
    if (words) terms.push(`"${words.join(" ")}"${prefix ? "*" : ""}`);
  }
  return terms.join(" AND ");
}

function fts5(query: string) {
  if (query.includes("\0")) throw invalid("args", "FTS5 query must not contain NUL bytes");
  return query.trim();
}

function filters({ since, before, role }: Pick<List, "since" | "before" | "role">) {
  return { since: since ?? 0, before: before ?? null, role: role ?? null };
}
const matches = `messageAt >= $since AND ($before IS NULL OR messageAt < $before) AND ($role IS NULL OR role = $role)`;

export function list(db: DatabaseSync, allowed: Allowed, args: List): Threads {
  const terms = args.title?.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms && !terms.length) return [];
  const ids = [...allowed.keys()].filter(id => {
    if (!terms) return true;
    const name = allowed.get(id)!.name.toLowerCase();
    return terms.every(term => name.includes(term));
  });
  if (!ids.length) return [];
  // One indexed range per candidate in a single statement. Entry order isn't timestamp order.
  const filtered = args.role !== undefined || args.since !== undefined || args.before !== undefined;
  const rows = db.prepare(`WITH latest AS MATERIALIZED (
    SELECT value AS session, (SELECT MAX(messageAt) FROM messages
      WHERE session = value AND ${matches}) AS at FROM json_each($ids)
  ) SELECT session, at FROM latest WHERE $includeEmpty OR at IS NOT NULL
    ORDER BY at ${args.sort === "oldest" ? "ASC" : "DESC"} NULLS LAST, session
    LIMIT $limit OFFSET $offset`)
    .all({ ...filters(args), ids: JSON.stringify(ids), includeEmpty: filtered ? 0 : 1,
      limit: args.limit ?? 20, offset: args.offset ?? 0 }) as unknown as { session: SessionId; at: number | null }[];
  return rows.map(({ session, at }) => ({ session, ...allowed.get(session)!, at: at ?? 0 }));
}

export function search(db: DatabaseSync, allowed: Allowed, args: Search, format: Format = 1): Hits {
  const native = args.syntax === "fts5";
  const match = native ? fts5(args.query) : expression(args.query, format);
  const ids = args.session === undefined ? [...allowed.keys()] : allowed.has(args.session) ? [args.session] : [];
  if (!match || !ids.length) return [];
  const relevance = args.sort === undefined || args.sort === "relevance";
  const orderBy = args.sort === "newest" ? "at DESC, id DESC" : args.sort === "oldest" ? "at ASC, id ASC" : "rank, at DESC, id DESC";
  const rankCol = relevance ? ", rank" : "";
  // Page before asking FTS for potentially large snippets.
  const stmt = db.prepare(`WITH page AS MATERIALIZED (
    SELECT m.session, m.rowid AS id, m.messageAt AS at${rankCol}
    FROM message_search JOIN messages m ON m.rowid = message_search.rowid
    WHERE message_search MATCH $match AND m.session IN (SELECT value FROM json_each($ids)) AND ${matches}
    ORDER BY ${orderBy} LIMIT $limit OFFSET $offset
  ), excerpts AS MATERIALIZED (
    SELECT p.*, m.conversation, m.entry, m.role, ${plain("snippet(message_search, 0, $marker, '', '…', 32)", format)} AS marked
    FROM page p CROSS JOIN message_search JOIN messages m ON m.rowid = p.id
    WHERE message_search.rowid = p.id AND message_search MATCH $match
  ), cropped AS (
    SELECT *, replace(marked, $marker, '') AS text, instr(marked, $marker) AS firstMatch FROM excerpts
  )
  SELECT session, conversation, entry, role, at,
    CASE WHEN length(text) <= 420 OR firstMatch <= 49 THEN substr(text, 1, 420)
         ELSE '…' || substr(text, firstMatch - 48, 419) END AS snippet
  FROM cropped ORDER BY ${orderBy}`);
  let rows: Omit<Hits[number], keyof Thread>[];
  try {
    rows = stmt.all({
      ...filters(args),
      marker: randomUUID(),
      match,
      ids: JSON.stringify(ids),
      limit: args.limit ?? 20,
      offset: args.offset ?? 0,
    }) as unknown as Omit<Hits[number], keyof Thread>[];
  } catch (err) {
    if (native && err instanceof Error && "errcode" in err && err.errcode === 1) {
      throw invalid("args", err.message);
    }
    throw err;
  }
  return rows.map(row => ({ ...row, ...allowed.get(row.session)! }));
}

// Unique index (session, entry). A long message can be resumed at a SQLite character offset.
export function read(db: DatabaseSync, allowed: Allowed, args: Read, format: Format = 1): Page {
  if (args.around !== undefined && (args.from === undefined || args.offset !== undefined || args.limit !== undefined))
    throw invalid("args", "around requires from and cannot be combined with limit or offset");
  if (args.offset !== undefined && args.from === undefined) throw invalid("args", "offset requires from");
  if (!allowed.has(args.session)) return [];
  const size = 8000;
  const offset = args.offset ?? 0;
  function range(from: number, conversation: string | undefined, previous: boolean, limit: number) {
    const rows = db.prepare(`SELECT conversation, entry, role, messageAt AS at,
      substr(${plain("text", format)}, CASE WHEN entry = ? THEN ? ELSE 1 END, ?) AS text FROM messages
      WHERE session = ? AND entry ${previous ? "<" : ">="} ? AND (? IS NULL OR conversation = ?)
      ORDER BY entry ${previous ? "DESC" : "ASC"} LIMIT ?`)
      .all(args.from ?? null, offset + 1, size + 1, args.session, from,
        conversation ?? null, conversation ?? null, limit) as unknown as Page;
    return previous ? rows.reverse() : rows;
  }
  let rows: Page;
  if (args.around !== undefined && args.from !== undefined) {
    const [anchor] = range(args.from, args.conversation, false, 1);
    if (anchor?.entry !== args.from) return [];
    rows = [...range(args.from, anchor.conversation, true, args.around), anchor,
      ...range(args.from + 1, anchor.conversation, false, args.around)];
  } else {
    rows = range(args.from ?? Number.MAX_SAFE_INTEGER, args.conversation, args.from === undefined, args.limit ?? 5);
  }
  return rows.map(row => {
    const chars = Array.from(row.text);
    if (chars.length <= size) return { ...row };
    return { ...row, text: chars.slice(0, size).join(""), nextOffset: (row.entry === args.from ? offset : 0) + size };
  });
}
