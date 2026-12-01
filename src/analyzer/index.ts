import { posix } from "node:path";
import ts from "typescript";
import { RULES, applyEdits, collectFunctions, highComplexity, isAsync, type Ctx, type Raw } from "./rules.js";
import { generateTests } from "./testgen.js";
import { SEVERITIES, SEVERITY_WEIGHT, type AgentId, type AgentSummary, type Category, type Edit, type FileResult, type Finding, type LogLine, type Review, type Severity, type SourceFile } from "./types.js";

export { applyEdits };
const CODE_FILE = /\.(c|m)?(j|t)sx?$/;
export const isCode = (p: string) => CODE_FILE.test(p) && !/(^|\/)(node_modules|dist|build|coverage)\//.test(p);
export const isTestFile = (p: string) => /(\.|\/)(test|spec)\.[cm]?[jt]sx?$|(^|\/)(__tests__|tests?)\//.test(p);

const kindOf = (p: string) => (p.endsWith("x") ? (p.includes("ts") ? ts.ScriptKind.TSX : ts.ScriptKind.JSX) : p.match(/\.[cm]?ts$/) ? ts.ScriptKind.TS : ts.ScriptKind.JS);

function exportedNames(sf: ts.SourceFile): Set<string> {
  const s = new Set<string>();
  const visit = (n: ts.Node) => {
    if (ts.isFunctionDeclaration(n) && n.name && ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) s.add(n.name.text);
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && /^(module\.exports|exports\.\w+)$/.test(n.left.getText()) ) {
      if (ts.isObjectLiteralExpression(n.right)) { for (const p of n.right.properties) if (p.name) s.add(p.name.getText()); }
      else if (ts.isIdentifier(n.right)) s.add(n.right.text);
      if (n.left.getText().startsWith("exports.")) s.add(n.left.getText().slice(8));
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return s;
}

function asyncFunctionNames(files: SourceFile[]): Set<string> {
  const names = new Set<string>();
  for (const f of files) {
    if (!isCode(f.path)) continue;
    const sf = ts.createSourceFile(f.path, f.content, ts.ScriptTarget.Latest, true, kindOf(f.path));
    const visit = (n: ts.Node) => {
      if (ts.isFunctionDeclaration(n) && n.name && isAsync(n)) names.add(n.name.text);
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer)) && isAsync(n.initializer)) names.add(n.name.text);
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return names;
}

export function analyzeFile(file: SourceFile, asyncNames: Set<string>): FileResult {
  const sf = ts.createSourceFile(file.path, file.content, ts.ScriptTarget.Latest, true, kindOf(file.path));
  const ctx: Ctx = { file: file.path, text: file.content, sf, asyncNames, exported: exportedNames(sf) };
  const raw: Raw[] = [];
  const visit = (n: ts.Node) => { for (const r of RULES) r(ctx, n, raw); ts.forEachChild(n, visit); };
  visit(sf);
  const diags = (sf as unknown as { parseDiagnostics: ts.DiagnosticWithLocation[] }).parseDiagnostics;
  if (diags.length) {
    const d = diags[0], line = sf.getLineAndCharacterOfPosition(d.start).line + 1;
    raw.push({ rule: "parse-error", title: "File could not be parsed", severity: "medium", category: "quality", agent: "intake", file: file.path, line, lines: [line],
      message: `Syntax error: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}. Rules may miss problems in this file.`, why: "A file that does not parse cannot be fully reviewed (and will not run). Fix the syntax first, then re-run the review.", refs: [] });
  }
  const functions = collectFunctions(ctx);
  highComplexity(ctx, functions, raw);
  return { file: file.path, findings: raw, functions, lines: file.content.split("\n").length };
}

const ORDER: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

/** Merges findings that share file + rule into one entry that lists every line. */
function group(raws: Raw[]): Raw[] {
  const map = new Map<string, Raw>();
  for (const r of raws) {
    const k = `${r.file}|${r.rule}|${r.fn ?? ""}`;
    const g = map.get(k);
    if (!g) { map.set(k, { ...r, lines: [...r.lines] }); continue; }
    g.lines.push(...r.lines);
    if (g.fix && r.fix) { g.fix = { ...g.fix, edits: [...g.fix.edits, ...r.fix.edits], before: g.fix.before + "\n" + r.fix.before, after: g.fix.after + "\n" + r.fix.after }; }
    else if (r.fix && !g.fix) g.fix = r.fix; else if (g.fix && !r.fix) g.fix = undefined;
  }
  return [...map.values()];
}

/**
 * Finding ids are derived from rule + file + function, not from the position in the list, so an id stays valid
 * after other findings are fixed. (Sequential ids shifted after every fix: a stale browser tab or a concurrent
 * request could then apply the fix of a different finding.)
 */
export function withIds(raws: Raw[]): Finding[] {
  const used = new Set<string>();
  return raws.map((r) => {
    let h = 0x811c9dc5;
    for (const ch of `${r.rule}|${r.file}|${r.fn ?? ""}`) { h ^= ch.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
    let id = `BUG-${h.toString(16).toUpperCase().padStart(8, "0").slice(0, 5)}`;
    for (let n = 2; used.has(id); n++) id = `BUG-${h.toString(16).toUpperCase().padStart(8, "0").slice(0, 5)}-${n}`;
    used.add(id);
    return { ...r, id };
  });
}

export function analyze(files: SourceFile[]): { findings: Finding[]; functions: import("./types.js").FnInfo[]; lines: number } {
  const asyncNames = asyncFunctionNames(files);
  const results = files.filter((f) => isCode(f.path) && !isTestFile(f.path)).map((f) => analyzeFile(f, asyncNames));
  const raws = group(results.flatMap((r) => r.findings)).sort((a, b) => ORDER[a.severity] - ORDER[b.severity] || a.file.localeCompare(b.file) || a.line - b.line);
  const findings = withIds(raws);
  return { findings, functions: results.flatMap((r) => r.functions), lines: results.reduce((s, r) => s + r.lines, 0) };
}

export function scoreOf(findings: Finding[], hasTests: boolean): { score: number; categories: Record<Category, number>; counts: Record<Severity, number> } {
  const counts: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0 };
  const cat: Record<Category, number> = { security: 100, quality: 100, performance: 100, tests: hasTests ? 100 : 60 };
  let total = 0;
  for (const f of findings) { counts[f.severity]++; const w = SEVERITY_WEIGHT[f.severity]; total += w; cat[f.category] = Math.max(0, cat[f.category] - w); }
  return { score: Math.max(0, 100 - total - (hasTests ? 0 : 5)), categories: cat, counts };
}

export interface ReviewInput { name: string; brief: string; projectType: string; profile: string; stack: string[]; priority: string; source: Review["source"]; files: SourceFile[] }

const AGENTS: { id: AgentId; name: string }[] = [
  { id: "intake", name: "Code Intake" }, { id: "frontend", name: "Frontend Reviewer" }, { id: "backend", name: "Backend Reviewer" }, { id: "security", name: "Security Scanner" },
  { id: "perf", name: "Performance Profiler" }, { id: "arch", name: "Architecture Analyst" }, { id: "tests", name: "Test Generator" }, { id: "srs", name: "Report Writer" },
];

const clock = (s: number) => `00:${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`.slice(3);

export function runReview(id: string, input: ReviewInput, now = new Date()): Review {
  const all = analyze(input.files);
  const only = input.profile === "Security" ? "security" : input.profile === "Performance" ? "performance" : undefined;
  const findings = only ? all.findings.filter((f) => f.category === only) : all.findings;
  const { functions, lines } = all;
  const codeFiles = input.files.filter((f) => isCode(f.path) && !isTestFile(f.path));
  const hasTestFiles = input.files.some((f) => isTestFile(f.path));
  const sc = scoreOf(findings, hasTestFiles);
  const tests = generateTests(findings, input.files);
  const by = (a: AgentId) => findings.filter((f) => f.agent === a);
  const fixable = findings.filter((f) => f.fix?.autoApply).length;
  const log: LogLine[] = [];
  let t = 0;
  const say = (agent: LogLine["agent"], text: string) => { log.push({ at: clock(t), agent, text }); t += 1 + (text.length % 3); };
  say("intake", `Indexed ${codeFiles.length} source file${codeFiles.length === 1 ? "" : "s"} (${lines} lines, ${functions.length} functions)`);
  say("intake", `Profile: ${input.profile}; stack: ${input.stack.join(", ") || "not specified"}`);
  say("frontend", `Scanned DOM sinks and browser APIs, ${by("frontend").length} finding(s)`);
  say("backend", `Checked input handling, async flow and error paths in ${functions.filter((f) => f.async).length} async function(s), ${by("backend").length} finding(s)`);
  for (const f of by("security")) say("security", `${f.severity.toUpperCase()} ${f.title} at ${f.file}:${f.line}`);
  for (const f of by("perf")) say("perf", `${f.title} at ${f.file}:${f.line}`);
  const heavy = functions.filter((f) => Number(f.complexity.slice(3)) > 10).length;
  say("arch", `Measured cyclomatic complexity of ${functions.length} functions, ${heavy} above the limit of 10`);
  say("tests", `Generated ${tests.length} Jest test(s) from findings${hasTestFiles ? "" : "; project has no test files"}`);
  say("srs", `Compiled report: ${findings.length} finding(s), score ${sc.score}/100`);
  say("pipeline", "Review complete");
  const agents: AgentSummary[] = AGENTS.map((a) => ({ id: a.id, name: a.name, result:
    a.id === "intake" ? `${codeFiles.length} files, ${lines} lines` : a.id === "tests" ? `${tests.length} tests generated` : a.id === "srs" ? "report ready" :
    a.id === "arch" ? `${heavy} complex function(s)` : `${by(a.id).length} issue(s)` }));
  return { id, name: input.name, brief: input.brief, projectType: input.projectType, profile: input.profile, stack: input.stack, priority: input.priority, source: input.source,
    createdAt: now.toISOString(), files: input.files, findings, functions, tests, hasTestFiles, score: sc.score, categories: sc.categories, counts: sc.counts, log, agents,
    confidence: findings.length ? Math.round((0.7 + 0.25 * (fixable / findings.length)) * 100) / 100 : 0.97 };
}

/** Applies the automatic fix of the given findings and returns the new file list. */
export function applyFixes(files: SourceFile[], findings: Finding[]): { files: SourceFile[]; applied: string[]; skipped: string[] } {
  const perFile = new Map<string, Edit[]>();
  const applied: string[] = []; const skipped: string[] = [];
  for (const f of findings) {
    if (!f.fix?.autoApply) { skipped.push(f.id); continue; }
    perFile.set(f.file, [...(perFile.get(f.file) ?? []), ...f.fix.edits]);
    applied.push(f.id);
  }
  return { files: files.map((f) => (perFile.has(f.path) ? { ...f, content: applyEdits(f.content, perFile.get(f.path)!) } : f)), applied, skipped };
}

export function severityRank(s: Severity) { return SEVERITIES.indexOf(s); }
export const toPosix = (p: string) => p.split("\\").join("/");
export const baseName = (p: string) => posix.basename(p);
