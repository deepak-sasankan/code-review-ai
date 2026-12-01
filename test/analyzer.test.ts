import assert from "node:assert/strict";
import { test } from "node:test";
import ts from "typescript";
import { analyze, applyFixes, runReview, scoreOf } from "../src/analyzer/index.js";
import { toIssuesCsv, toMarkdown } from "../src/analyzer/report.js";
import { SAMPLE_META, loadSample } from "../src/analyzer/sample.js";
import type { SourceFile } from "../src/analyzer/types.js";

const one = (code: string, path = "src/a.js"): SourceFile[] => [{ path, content: code }];
const rules = (code: string, path = "src/a.js") => analyze(one(code, path)).findings.map((f) => f.rule);
const input = (files: SourceFile[]) => ({ ...SAMPLE_META, source: { kind: "sample" as const, label: "t" }, files });

test("sample project: the seeded bugs are all found, exactly once", () => {
  const { findings } = analyze(loadSample());
  const got = findings.map((f) => f.rule).sort();
  assert.deepEqual(got, ["hardcoded-secret", "missing-validation", "n-plus-one", "no-pagination", "plaintext-password", "sql-injection", "unhandled-promise", "unhandled-promise", "unsafe-default-role"]);
  assert.ok(!findings.some((f) => f.file.endsWith("routes/users.js")), "the clean route file must have no findings");
});

test("findings are ordered critical first and ids are sequential", () => {
  const { findings } = analyze(loadSample());
  assert.deepEqual(findings.map((f) => f.id), findings.map((_, i) => `BUG-${String(i + 1).padStart(2, "0")}`));
  assert.equal(findings[0].severity, "critical");
  assert.equal(findings.at(-1)!.severity, "medium");
});

test("sql-injection: concatenation and template literals, not parameterised queries", () => {
  assert.deepEqual(rules(`async function f(e){ return db.query("SELECT * FROM u WHERE e = '" + e + "'"); }`), ["sql-injection"]);
  assert.deepEqual(rules("async function f(e){ return db.query(`SELECT * FROM u WHERE e = '${e}'`); }"), ["sql-injection"]);
  assert.deepEqual(rules(`async function f(e){ return db.query("SELECT * FROM u WHERE e = ?", [e]); }`), []);
  assert.deepEqual(rules(`const s = "SELECT * FROM u WHERE e = '" + e + "'"; console.log(s);`), [], "not passed to a query call");
});

test("sql-injection fix produces a bound parameter and valid code", () => {
  const f = analyze(one(`async function f(a, b){ return db.query("SELECT * FROM t WHERE a = '" + a + "' AND b = " + b); }`)).findings[0];
  assert.equal(f.fix?.after.trim(), `async function f(a, b){ return db.query("SELECT * FROM t WHERE a = ? AND b = ?", [a, b]); }`);
});

test("rules ignore strings and comments that only look like problems", () => {
  assert.deepEqual(rules(`// db.query("SELECT * FROM u WHERE e = '" + e + "'")\nconst doc = "password: data.password";`), []);
});

test("hardcoded-secret: flags literals, ignores env lookups and short placeholders", () => {
  assert.deepEqual(rules(`module.exports = { apiKey: "sk_live_abcdef123456" };`), ["hardcoded-secret"]);
  assert.deepEqual(rules(`module.exports = { apiKey: process.env.API_KEY };`), []);
  assert.deepEqual(rules(`const token = "abc";`), []);
  const f = analyze(one(`const jwtSecret = "super-long-secret-value";`)).findings[0];
  assert.match(f.fix!.after, /process\.env\.JWT_SECRET/);
});

test("n-plus-one only fires for awaited data calls inside loops", () => {
  assert.deepEqual(rules(`async function f(ids){ for (const i of ids) { await db.query("SELECT 1 FROM t WHERE id = ?", [i]); } }`), ["n-plus-one"]);
  assert.deepEqual(rules(`async function f(ids){ await db.query("SELECT 1 FROM t WHERE id IN (?)", [ids]); }`), []);
  assert.deepEqual(rules(`async function f(ids){ for (const i of ids) { await sleep(10); } }`), []);
});

test("unhandled-promise needs an async callee; awaited calls are fine", () => {
  const src = `async function ping(){}\nasync function a(){ ping(); }\nasync function b(){ await ping(); }\nfunction c(){ plain(); }`;
  const f = analyze(one(src)).findings;
  assert.equal(f.length, 1);
  assert.equal(f[0].fn, "a");
});

test("unhandled-promise sees async functions defined in other files", () => {
  const files: SourceFile[] = [{ path: "n.js", content: "async function notify(){}\nmodule.exports={notify};" }, { path: "a.js", content: "const {notify}=require('./n');\nasync function go(){ notify(); }" }];
  assert.equal(analyze(files).findings.length, 1);
});

test("empty-catch, loose-equality, dynamic-code, dom-xss", () => {
  assert.deepEqual(rules(`try { f(); } catch (e) {}`), ["empty-catch"]);
  assert.deepEqual(rules(`try { f(); } catch (e) { /* ignore: cleanup is best effort */ }`), []);
  assert.deepEqual(rules(`if (a == b) {}\nif (a != null) {}`), ["loose-equality"]);
  assert.deepEqual(rules(`eval(code); new Function("a", body);`), ["dynamic-code"]);
  assert.deepEqual(rules(`el.innerHTML = user.bio;\nel.innerHTML = "<b>ok</b>";`), ["dom-xss"]);
});

test("high-complexity flags only functions above the limit", () => {
  const body = Array.from({ length: 11 }, (_, i) => `if (x === ${i}) return ${i};`).join("\n");
  assert.deepEqual(rules(`function big(x){\n${body}\n}\nfunction small(x){ return x ? 1 : 2; }`), ["high-complexity"]);
});

test("TypeScript files are analysed too", () => {
  assert.deepEqual(rules(`export async function q(db: any, id: string): Promise<unknown> { return db.query(\`SELECT * FROM t WHERE id = '\${id}'\`); }`, "src/q.ts"), ["sql-injection"]);
});

test("applying every automatic fix leaves valid code and only the manual finding", () => {
  const files = loadSample();
  const r = runReview("t", input(files));
  const out = applyFixes(files, r.findings);
  assert.equal(out.applied.length, 8);
  assert.deepEqual(out.skipped, ["BUG-08"]);
  for (const f of out.files) {
    const sf = ts.createSourceFile(f.path, f.content, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    assert.equal((sf as unknown as { parseDiagnostics: unknown[] }).parseDiagnostics.length, 0, `${f.path} must still parse`);
  }
  const after = runReview("t", input(out.files));
  assert.deepEqual(after.findings.map((x) => x.rule), ["n-plus-one"]);
  assert.ok(after.score > r.score + 60);
});

test("fixing is idempotent: a second run changes nothing", () => {
  const first = applyFixes(loadSample(), runReview("t", input(loadSample())).findings).files;
  const again = applyFixes(first, runReview("t", input(first)).findings);
  assert.deepEqual(again.files, first);
});

test("scoring: weights, test penalty and floor at zero", () => {
  const f = (severity: "critical" | "high" | "medium" | "low", category: "security" | "quality" = "security") => ({ severity, category }) as never;
  assert.equal(scoreOf([], true).score, 100);
  assert.equal(scoreOf([], false).score, 95);
  assert.equal(scoreOf([f("critical"), f("high"), f("medium"), f("low")], true).score, 100 - 15 - 6 - 4 - 2);
  assert.equal(scoreOf(Array.from({ length: 10 }, () => f("critical")), true).score, 0);
});

test("sample review snapshot: score, counts and generated tests", () => {
  const r = runReview("t", input(loadSample()), new Date("2026-01-01T00:00:00Z"));
  assert.equal(r.score, 22);
  assert.deepEqual(r.counts, { critical: 3, high: 2, medium: 4, low: 0 });
  assert.equal(r.tests.length, r.findings.length);
  assert.equal(r.agents.length, 8);
  assert.ok(r.log.at(-1)!.text === "Review complete");
});

test("generated Jest tests are syntactically valid JavaScript", () => {
  const r = runReview("t", input(loadSample()));
  for (const t of r.tests) {
    const sf = ts.createSourceFile(t.name, t.code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    assert.equal((sf as unknown as { parseDiagnostics: unknown[] }).parseDiagnostics.length, 0, t.name);
    assert.match(t.code, /describe\(|it\./);
  }
});

test("reports: three views differ and exports are well formed", () => {
  const r = runReview("t", input(loadSample()));
  const dev = toMarkdown(r, "developer"), qa = toMarkdown(r, "qa"), client = toMarkdown(r, "client");
  assert.match(dev, /```diff/);
  assert.match(qa, /Release gate/);
  assert.match(client, /What matters most/);
  assert.ok(!client.includes("```"), "client view has no code");
  const csv = toIssuesCsv(r).trim().split("\n");
  assert.equal(csv[0], '"Summary","Description","Priority","Labels","Issue Type"');
  assert.ok(csv.length > r.findings.length, "multi-line descriptions are quoted, so rows >= findings");
});

test("review profile limits the findings to its category", () => {
  const files = loadSample();
  const sec = runReview("t", { ...input(files), profile: "Security" });
  assert.ok(sec.findings.length > 0 && sec.findings.every((f) => f.category === "security"));
  assert.deepEqual(sec.findings.map((f) => f.id), sec.findings.map((_, i) => `BUG-${String(i + 1).padStart(2, "0")}`));
  const perf = runReview("t", { ...input(files), profile: "Performance" });
  assert.deepEqual(perf.findings.map((f) => f.rule).sort(), ["n-plus-one", "no-pagination"]);
});
