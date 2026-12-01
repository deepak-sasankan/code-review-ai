#!/usr/bin/env node
/** codereview <dir> [--view developer|qa|client] [--format md|json] [--fail-under N] */
import { resolve } from "node:path";
import { runReview } from "./analyzer/index.js";
import { readProject } from "./analyzer/fs.js";
import { toMarkdown, VIEWS, type View } from "./analyzer/report.js";

const args = process.argv.slice(2);
const flag = (n: string, d: string) => { const i = args.indexOf(`--${n}`); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const dir = args.find((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--")));
if (!dir) { console.error("usage: codereview <dir> [--view developer|qa|client] [--format md|json] [--fail-under N]"); process.exit(2); }
const view = flag("view", "developer") as View;
if (!VIEWS.includes(view)) { console.error("--view must be developer, qa or client"); process.exit(2); }
const root = resolve(dir);
const files = readProject(root);
if (!files.length) { console.error(`no JavaScript or TypeScript files under ${root}`); process.exit(2); }
const r = runReview("cli-run", { name: root.split(/[\\/]/).pop() ?? "project", brief: "", projectType: "Node.js", profile: "Full review", stack: [], priority: "Balanced", source: { kind: "files", label: root }, files });
console.log(flag("format", "md") === "json" ? JSON.stringify({ score: r.score, counts: r.counts, findings: r.findings.map(({ fix, ...f }) => ({ ...f, autoFix: !!fix?.autoApply })) }, null, 2) : toMarkdown(r, view));
const min = Number(flag("fail-under", "0"));
process.exit(r.score < min ? 1 : 0);
