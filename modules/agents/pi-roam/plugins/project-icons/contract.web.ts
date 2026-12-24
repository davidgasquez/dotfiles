import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { plugin } from "@earendil-works/pi-roam/v1/web";
import type { RailRow } from "@earendil-works/pi-roam/v1/web/coding";

export const iconsWeb = plugin("david.project-icons");
export type Target = { workspace: WorkspaceId; name: string };
export const ProjectLine = iconsWeb.component<{ row: RailRow }>("project-line");
export const ProjectLogo = iconsWeb.component<{ target: Target }>("project-logo");
