import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

// Resolve on the host before entering a project. Ignore relative PATH entries.
export function agy() {
  for (const dir of (process.env.PATH ?? "").split(delimiter).filter(isAbsolute)) {
    try {
      const file = realpathSync(join(dir, "agy"));
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return file;
    } catch { /* Not installed here. */ }
  }
  throw new Error("Antigravity CLI not found. Install agy on This device.");
}
