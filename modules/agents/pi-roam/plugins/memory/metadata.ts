import { DatabaseSync } from "node:sqlite";
import type { SessionId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import type { List, Thread } from "./own.ts";

const WORKSPACES = "pi.things.store:pi.things.workspaces";

// Read-only access to Roam's v1 workspaces table. Fail closed on unsupported formats.
export function withStore<T>(file: string, run: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    const ready = db.prepare(`SELECT 1 FROM chord_tables WHERE name = ?
      AND json_extract(definition, '$.version') = 1 AND json_extract(definition, '$.state') = 'ready'`).get(WORKSPACES);
    if (!ready) throw Error("Unsupported Pi workspace metadata format");
    return run(db);
  } finally { db.close(); }
}

export type ThreadFilter = Pick<List, "scope" | "project"> & { session?: SessionId };

// Walk from Pi root so deleted workspaces and orphans are excluded.
// Personal Pi: includes private places, archived threads, the current session, and all projects.
export function threads(db: DatabaseSync, { scope, project, session: only }: ThreadFilter = {}): Map<SessionId, Thread> {
  const rows = db.prepare(`WITH RECURSIVE tree(id, project, archived) AS (
      SELECT workspace, NULL, 0 FROM "pi.things.store:pi.things.workspaces"
      WHERE parent = '' AND kind = 'pi.things.pi' AND archivedAt = 0 AND archived = 0
      UNION ALL
      SELECT w.workspace,
        CASE WHEN w.kind = $projectKind THEN w.workspace ELSE t.project END,
        CASE WHEN t.archived = 1 OR w.archived = 1 OR w.archivedAt > 0 THEN 1 ELSE 0 END
      FROM tree t JOIN "pi.things.store:pi.things.workspaces" w ON w.parent = t.id
      WHERE w.workspace != ''
    )
    SELECT w.workspace AS session, w.name, t.archived, t.project
    FROM tree t JOIN "pi.things.store:pi.things.workspaces" w ON w.workspace = t.id
    WHERE w.kind = $sessionKind
      AND ($only IS NULL OR w.workspace = $only)
      AND ($project IS NULL OR t.project = $project)
      AND ($scope IS NULL OR $scope = 'all'
        OR ($scope = 'live' AND t.archived = 0)
        OR ($scope = 'archived' AND t.archived = 1))`)
    .all({
      only: only ?? null,
      project: project ?? null,
      scope: scope ?? null,
      projectKind: Project.name,
      sessionKind: SessionWorkspace.name,
    }) as unknown as { session: SessionId; name: string; archived: number; project: WorkspaceId | null }[];
  const result = new Map<SessionId, Thread>();
  for (const { session, name, archived, project: proj } of rows) {
    result.set(session, { name, archived: archived === 1, ...(proj && { project: proj }) });
  }
  return result;
}
