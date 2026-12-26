import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { plugin } from "@earendil-works/pi-roam/v1/web";
import type { ReactNode } from "react";

// Only open levels have a list. A folded project with local rows must still be visible.
export type LocalRowsProps = {
  lists: ReadonlyMap<WorkspaceId, Element>;
  children: (occupied: ReadonlySet<WorkspaceId>) => ReactNode;
};
export const LocalRows = plugin("david.sidebar").component<LocalRowsProps>("local-rows");
