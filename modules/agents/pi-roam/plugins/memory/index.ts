import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { Hits, List, Page, Read, Search, Thread, Threads } from "./own.ts";

// pi.search format 1. No writable handle, new tables, background scans or retained connections.
export function withIndex<T>(file: string, run: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (db.prepare("PRAGMA user_version").get()?.user_version !== 1) throw Error("Unsupported Pi search index format");
    return run(db);
  } finally { db.close(); }
}

type Allowed = ReadonlyMap<SessionId, Thread>;

// Match Pi's history search: every term is a literal phrase, only a bare trailing * is special.
function expression(query: string) {
  const terms: string[] = [];
  for (const [, quoted, bare] of query.matchAll(/"([^"]*)"|(\S+)/gu)) {
    const words = (quoted ?? bare).match(/[\p{L}\p{N}\p{M}]+/gu);
    if (words) terms.push(`"${words.join(' ')}"${bare?.endsWith('*') ? '*' : ''}`);
  }
  return terms.join(' AND ');
}

function filters({ since, before, role }: List) {
  return { since: since ?? 0, before: before ?? null, role: role ?? null };
}
const matches = `messageAt >= $since AND ($before IS NULL OR messageAt < $before) AND ($role IS NULL OR role = $role)`;

export function list(db: DatabaseSync, allowed: Allowed, args: List): Threads {
  const last = db.prepare(`SELECT messageAt FROM messages WHERE session = ? AND ${matches} ORDER BY entry DESC LIMIT 1`);
  const params = filters(args);
  const rows: Threads = [];
  for (const [session, thread] of allowed) {
    const row = last.get(params, session);
    if (!row && (args.role || args.since !== undefined || args.before !== undefined)) continue;
    rows.push({ session, ...thread, at: Number(row?.messageAt ?? 0) });
  }
  const offset = args.offset ?? 0;
  return rows.sort((a, b) => b.at - a.at || a.session.localeCompare(b.session)).slice(offset, offset + (args.limit ?? 10));
}

export function search(db: DatabaseSync, allowed: Allowed, args: Search): Hits {
  const match = expression(args.query);
  const ids = args.session === undefined ? [...allowed.keys()] : allowed.has(args.session) ? [args.session] : [];
  if (!match || !ids.length) return [];
  // Rank one hit per thread per round. Page before asking FTS for potentially large snippets.
  const rows = db.prepare(`WITH candidates AS MATERIALIZED (
    SELECT m.session, m.rowid AS id, m.messageAt AS at, rank
    FROM message_search JOIN messages m ON m.rowid = message_search.rowid
    WHERE message_search MATCH $match AND m.session IN (SELECT value FROM json_each($ids)) AND ${matches}
  ), page AS MATERIALIZED (
    SELECT *, row_number() OVER (PARTITION BY session ORDER BY rank, at DESC, id DESC) AS round
    FROM candidates ORDER BY round, rank, at DESC, id DESC LIMIT $limit OFFSET $offset
  ), excerpts AS MATERIALIZED (
    SELECT p.*, m.conversation, m.entry, m.role, snippet(message_search, 0, $marker, '', '…', 32) AS marked
    FROM page p CROSS JOIN message_search JOIN messages m ON m.rowid = p.id
    WHERE message_search.rowid = p.id AND message_search MATCH $match
  ), cropped AS (
    SELECT *, replace(marked, $marker, '') AS text, instr(marked, $marker) AS firstMatch FROM excerpts
  )
  SELECT session, conversation, entry, role, at,
    CASE WHEN length(text) <= 420 OR firstMatch <= 49 THEN substr(text, 1, 420)
         ELSE '…' || substr(text, firstMatch - 48, 419) END AS snippet
  FROM cropped ORDER BY round, rank, at DESC, id DESC`)
    .all({ ...filters(args), marker: randomUUID(), match, ids: JSON.stringify(ids), limit: args.limit ?? 8,
      offset: args.offset ?? 0 }) as unknown as Omit<Hits[number], keyof Thread>[];
  return rows.map(row => ({ ...row, ...allowed.get(row.session)! }));
}

// Unique index (session, entry). A long message can be resumed at a SQLite character offset.
export function read(db: DatabaseSync, allowed: Allowed, args: Read): Page {
  if (!allowed.has(args.session)) return [];
  const size = 8000;
  const offset = args.offset ?? 0;
  function range(from: number, conversation: string | undefined, previous: boolean, limit: number) {
    const rows = db.prepare(`SELECT conversation, entry, role, messageAt AS at,
      substr(text, CASE WHEN entry = ? THEN ? ELSE 1 END, ?) AS text FROM messages
      WHERE session = ? AND entry ${previous ? '<' : '>='} ? AND (? IS NULL OR conversation = ?)
      ORDER BY entry ${previous ? 'DESC' : 'ASC'} LIMIT ?`)
      .all(args.from ?? null, offset + 1, size + 1, args.session, from,
        conversation ?? null, conversation ?? null, limit) as unknown as Page;
    return previous ? rows.reverse() : rows;
  }
  let rows: Page;
  if (args.around !== undefined) {
    if (args.from === undefined || args.offset !== undefined || args.limit !== undefined)
      throw Error('around requires from and cannot be combined with limit or offset');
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
    return { ...row, text: chars.slice(0, size).join(''), nextOffset: (row.entry === args.from ? offset : 0) + size };
  });
}
