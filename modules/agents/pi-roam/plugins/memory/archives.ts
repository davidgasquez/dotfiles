import { DatabaseSync } from "node:sqlite";
import type { SessionId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MessagesId } from "@earendil-works/pi-roam/v1/agent-to-agent";
import type { Thread } from "./own.ts";

// Archived places have no live Workspace or broker entries. Reconstruct only the ordinary
// shared network from a read-only snapshot of Roam's v1 tables. Never restore a worker.
const tables = ["workspaces", "places", "switches", "roles", "elevations"]
  .map(name => `pi.things.store:pi.things.${name}`).concat("pi.agent-to-agent.store:pi.agent-to-agent.inboxes");

export function archives(file: string, caller: SessionId, network: MessagesId, only?: SessionId) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("BEGIN");
    const ready = db.prepare(`SELECT count(*) AS n FROM chord_tables WHERE name IN (SELECT value FROM json_each(?))
      AND json_extract(definition, '$.version') = 1 AND json_extract(definition, '$.state') = 'ready'`);
    if (ready.get(JSON.stringify(tables))?.n !== tables.length) throw Error("Unsupported Pi archive metadata format");

    // Walk from Pi, never from a hit: a missing/removed or private ancestor cuts off its subtree.
    // A nearer broker replaces the inherited one. Conservatively stop inheritance on a hide;
    // don't infer re-enables or admin grants. Exclude outside roles that could make a restored
    // session Private, even if the other end of the grant is itself archived.
    const rows = db.prepare(`WITH RECURSIVE
      brokers AS (SELECT workspace, thing, archivedAt FROM "pi.things.store:pi.things.places"
        WHERE kind = 'pi.agent-to-agent.messages'),
      hidden AS (SELECT DISTINCT sw.workspace FROM "pi.things.store:pi.things.switches" sw
        JOIN brokers b ON sw.itemKey = 'thing/' || b.thing WHERE sw.shown = 0),
      shared(id, project, network) AS (
        SELECT w.workspace, NULL, b.thing FROM "pi.things.store:pi.things.workspaces" w
        LEFT JOIN brokers b ON b.workspace = w.workspace AND b.archivedAt = 0
        WHERE w.parent = '' AND w.kind = 'pi.things.pi' AND w.private = 0 AND w.archivedAt = 0
        UNION ALL
        SELECT w.workspace, CASE WHEN w.kind = 'pi.coding.project' THEN w.workspace ELSE s.project END,
          CASE WHEN b.thing IS NOT NULL THEN b.thing WHEN hidden.workspace IS NULL THEN s.network END
        FROM shared s JOIN "pi.things.store:pi.things.workspaces" w ON w.parent = s.id
        LEFT JOIN brokers b ON b.workspace = w.workspace
        LEFT JOIN hidden ON hidden.workspace = w.workspace
        WHERE w.private = 0
      )
      SELECT w.workspace AS session, w.name, s.project FROM shared s
      JOIN "pi.things.store:pi.things.workspaces" w ON w.workspace = s.id
      LEFT JOIN "pi.agent-to-agent.store:pi.agent-to-agent.inboxes" i ON i.session = s.id
      WHERE s.network = $network AND EXISTS (SELECT 1 FROM shared WHERE id = $caller AND network = $network)
        AND w.kind = 'pi.sessions.session' AND w.archived = 1 AND w.archivedAt > 0
        AND s.id != $caller AND ($only IS NULL OR s.id = $only)
        AND (i.session IS NULL OR i.inbox = 'open')
        AND NOT EXISTS (SELECT 1 FROM "pi.things.store:pi.things.roles"
          WHERE partyKey = 'agent/' || s.id AND at != s.id AND role != 'none')
        AND NOT EXISTS (SELECT 1 FROM "pi.things.store:pi.things.elevations"
          WHERE partyKey = 'agent/' || s.id AND at != s.id)`)
      .all({ caller, network, only: only ?? null }) as unknown as { session: SessionId; name: string; project: WorkspaceId | null }[];
    const threads = new Map<SessionId, Thread>();
    for (const { session, name, project } of rows) {
      threads.set(session, { name, archived: true, ...(project && { project }) });
    }
    return threads;
  } finally { db.close(); }
}
