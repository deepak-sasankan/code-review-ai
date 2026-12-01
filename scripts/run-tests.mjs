// Runs the compiled tests with explicit file names: `node --test` only expands globs on Node 21+.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";

const files = readdirSync("dist/test").filter((f) => f.endsWith(".test.js")).map((f) => `dist/test/${f}`);
const r = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit" });
process.exit(r.status ?? 1);
