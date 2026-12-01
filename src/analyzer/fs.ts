import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { SourceFile } from "./types.js";

const SKIP = new Set(["node_modules", ".git", "dist", "build", "coverage", ".next"]);
export const MAX_FILE_BYTES = 400_000;
export const MAX_FILES = 300;

/** Reads every JS/TS/JSON file under `root` (posix-style relative paths), skipping vendor and build folders. */
export function readProject(root: string): SourceFile[] {
  const out: SourceFile[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      if (SKIP.has(name) || out.length >= MAX_FILES) continue;
      const p = join(dir, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (/\.(c|m)?(j|t)sx?$/.test(name) && st.size <= MAX_FILE_BYTES) out.push({ path: relative(root, p).split("\\").join("/"), content: readFileSync(p, "utf8") });
    }
  };
  walk(root);
  return out;
}
