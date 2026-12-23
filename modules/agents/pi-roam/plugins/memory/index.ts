import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { Hits, Page, Read, Search } from "./own.ts";

// pi.search format 1. No writable handle, new tables, background scans or retained connections.
export function withIndex<T>(file: string, run: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (db.prepare("PRAGMA user_version").get()?.user_version !== 1) throw Error("Unsupported Pi search index format");
    return run(db);
  } finally { db.close(); }
}

// Quote every term, including FTS operators. Quoted phrases stay together.
export function search(db: DatabaseSync, allowed: ReadonlyMap<SessionId, string>, args: Search): Hits {
  const terms = args.query.match(/"[^"]+"|[^\s"]+/gu) ?? [];
  const match = terms.map(s => s.replaceAll('"', '')).filter(s => /[\p{L}\p{N}]/u.test(s))
    .map(s => `"${s}"`).join(' AND ');
  const ids = args.session === undefined ? [...allowed.keys()] : allowed.has(args.session) ? [args.session] : [];
  if (!match || !ids.length) return [];
  // Like pi.search, mark the first match before cropping: 32 tokens can span far more than 420 characters.
  const rows = db.prepare(`WITH ranked AS MATERIALIZED (
    SELECT m.session, m.conversation, m.entry, m.role, m.messageAt AS at, m.rowid AS id, rank,
      snippet(message_search, 0, $marker, '', '…', 32) AS marked
    FROM message_search JOIN messages m ON m.rowid = message_search.rowid
    WHERE message_search MATCH ? AND m.session IN (SELECT value FROM json_each(?))
    ORDER BY rank, at DESC, id DESC LIMIT ? OFFSET ?
  ), excerpt AS (
    SELECT *, replace(marked, $marker, '') AS text, instr(marked, $marker) AS firstMatch FROM ranked
  )
  SELECT session, conversation, entry, role, at,
    CASE WHEN length(text) <= 420 OR firstMatch <= 49 THEN substr(text, 1, 420)
         ELSE '…' || substr(text, firstMatch - 48, 419) END AS snippet
  FROM excerpt ORDER BY rank, at DESC, id DESC`)
    .all({ marker: randomUUID() }, match, JSON.stringify(ids), args.limit ?? 8, args.offset ?? 0) as unknown as Omit<Hits[number], 'name'>[];
  return rows.map(row => ({ ...row, name: allowed.get(row.session)! }));
}

// Unique index (session, entry). A long message can be resumed at a SQLite character offset.
export function read(db: DatabaseSync, allowed: ReadonlyMap<SessionId, string>, args: Read): Page {
  if (!allowed.has(args.session)) return [];
  const offset = args.offset ?? 0;
  const latest = args.from === undefined;
  const size = 8000;
  const rows = db.prepare(`SELECT conversation, entry, role, messageAt AS at,
    substr(text, CASE WHEN entry = ? THEN ? ELSE 1 END, ?) AS text FROM messages
    WHERE session = ? AND entry >= ? AND (? IS NULL OR conversation = ?)
    ORDER BY entry ${latest ? 'DESC' : 'ASC'} LIMIT ?`)
    .all(args.from ?? null, offset + 1, size + 1, args.session, args.from ?? 1,
      args.conversation ?? null, args.conversation ?? null, args.limit ?? 5) as unknown as Page;
  return (latest ? rows.reverse() : rows).map(row => {
    const chars = Array.from(row.text);
    if (chars.length <= size) return { ...row };
    return { ...row, text: chars.slice(0, size).join(''), nextOffset: (row.entry === args.from ? offset : 0) + size };
  });
}
