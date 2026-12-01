import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createApp } from "../src/server/app.js";
import type { Fetch } from "../src/github/bot.js";

let dir: string; let base: string; let close: () => void;
let patch = "@@ -1,1 +1,1 @@\n-old line\n+async function f(e){ return db.query(\"SELECT * FROM u WHERE e = '\" + e + \"'\"); }";
const calls: { url: string; method?: string; body?: string }[] = [];

const b64 = (s: string) => Buffer.from(s).toString("base64");
const fakeFetch: Fetch = async (url, init) => {
  calls.push({ url, method: init?.method, body: init?.body });
  const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data) });
  if (url.endsWith("/pulls/7/files?per_page=100")) return ok([{ filename: "src/user.js", status: "modified", patch }, { filename: "README.md", status: "modified" }, { filename: "src/old.js", status: "removed" }]);
  if (url.includes("/contents/src/user.js")) return ok({ encoding: "base64", content: b64(`async function f(e){ return db.query("SELECT * FROM u WHERE e = '" + e + "'"); }\n`) });
  if (url.endsWith("/pulls/7/reviews")) return ok({ id: 1 });
  if (url.endsWith("/repos/acme/shop")) return ok({ default_branch: "main" });
  if (url.includes("/git/trees/main")) return ok({ tree: [{ path: "index.js", type: "blob", size: 40 }, { path: "logo.png", type: "blob", size: 9 }, { path: "node_modules/x/i.js", type: "blob", size: 9 }] });
  if (url.includes("/contents/index.js")) return ok({ encoding: "base64", content: b64(`const apiKey = "sk_live_abcdef123456";\n`) });
  return { ok: false, status: 404, json: async () => ({}), text: async () => "nope" };
};

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "cr-"));
  const app = createApp({ dataDir: dir, webDir: join(dir, "none"), fetchImpl: fakeFetch, githubToken: "t0ken", webhookSecret: "whsec" });
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  close = () => app.close();
});
after(() => { close(); rmSync(dir, { recursive: true, force: true }); });

const post = (path: string, body: unknown, headers: Record<string, string> = {}) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });

test("health and sample", async () => {
  assert.deepEqual(await (await fetch(base + "/api/health")).json(), { ok: true, github: true });
  const s = await (await fetch(base + "/api/sample")).json() as { files: unknown[] };
  assert.ok(s.files.length >= 5);
});

test("review the sample, apply one fix, then all fixes, then export", async () => {
  const res = await post("/api/reviews", { source: "sample" });
  assert.equal(res.status, 201);
  const r = await res.json() as { id: string; score: number; findings: { id: string; rule: string }[] };
  assert.equal(r.score, 22);

  const one = await (await post(`/api/reviews/${r.id}/fix`, { ids: [r.findings.find((f) => f.rule === "sql-injection")!.id] })).json() as { scoreAfter: number; review: { findings: { rule: string }[] } };
  assert.equal(one.scoreAfter, 37);
  assert.ok(!one.review.findings.some((f) => f.rule === "sql-injection"));

  const all = await (await post(`/api/reviews/${r.id}/fix`, { all: true })).json() as { scoreAfter: number; skipped: string[] };
  assert.equal(all.scoreAfter, 91);
  assert.equal((await post(`/api/reviews/${r.id}/fix`, { all: true })).status, 400, "only the manual finding is left, so there is nothing to apply");

  const md = await fetch(`${base}/api/reviews/${r.id}/export?view=client&format=md`);
  assert.match(md.headers.get("content-disposition") ?? "", /attachment/);
  assert.match(await md.text(), /Summary/);
  assert.equal((await fetch(`${base}/api/reviews/${r.id}/export?view=qa&format=csv`)).status, 200);
  assert.equal((await fetch(`${base}/api/reviews/${r.id}/export?view=bogus`)).status, 400);
  assert.equal((await fetch(`${base}/api/reviews/${r.id}/export?format=pdf`)).status, 400);
});

test("review uploaded files and validate bad input", async () => {
  const ok = await post("/api/reviews", { name: "Mine", files: [{ path: "a.js", content: "eval(x);" }] });
  assert.equal(ok.status, 201);
  assert.equal(((await ok.json()) as { findings: unknown[] }).findings.length, 1);
  assert.equal((await post("/api/reviews", { files: [{ path: "../etc/passwd.js", content: "x" }] })).status, 400);
  assert.equal((await post("/api/reviews", { files: [{ path: "a.txt", content: "x" }] })).status, 400);
  assert.equal((await post("/api/reviews", "not json")).status, 400);
  assert.equal((await fetch(base + "/api/reviews/..%2F..%2Fetc")).status, 404);
  assert.equal((await post("/api/reviews/doesnotexist1/fix", { all: true })).status, 404);
});

test("import a GitHub repository (mocked API), skipping non-code and vendored files", async () => {
  const res = await post("/api/reviews", { source: "github", repo: "https://github.com/acme/shop", name: "Shop" });
  assert.equal(res.status, 201);
  const r = await res.json() as { files: { path: string }[]; findings: { rule: string }[]; source: { label: string; branch: string } };
  assert.deepEqual(r.files.map((f) => f.path), ["index.js"]);
  assert.deepEqual(r.findings.map((f) => f.rule), ["hardcoded-secret"]);
  assert.deepEqual([r.source.label, r.source.branch], ["acme/shop", "main"]);
  assert.equal((await post("/api/reviews", { source: "github", repo: "not a repo" })).status, 400);
});

const event = { action: "opened", pull_request: { number: 7, draft: false, head: { sha: "abc123" } }, repository: { full_name: "acme/shop" } };
const sign = (body: string) => "sha256=" + createHmac("sha256", "whsec").update(body).digest("hex");

test("webhook: rejects bad signatures, ignores other events, reviews a PR and posts one review", async () => {
  const body = JSON.stringify(event);
  assert.equal((await post("/api/github/webhook", body, { "x-hub-signature-256": "sha256=00", "x-github-event": "pull_request" })).status, 401);
  assert.equal((await post("/api/github/webhook", body, { "x-github-event": "pull_request" })).status, 401);
  const push = JSON.stringify({ ref: "refs/heads/main" });
  assert.equal((await post("/api/github/webhook", push, { "x-hub-signature-256": sign(push), "x-github-event": "push" })).status, 202);

  calls.length = 0;
  const res = await post("/api/github/webhook", body, { "x-hub-signature-256": sign(body), "x-github-event": "pull_request" });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { reviewed: true, findings: 1, score: 85, commented: 1 });
  assert.equal(calls.filter((c) => c.method === "POST").length, 1, "exactly one review is posted");
  assert.ok(!calls.some((c) => c.url.includes("README.md") || c.url.includes("old.js")), "non-code and deleted files are never fetched");
  const posted = JSON.parse(calls.find((c) => c.method === "POST")!.body!);
  assert.equal(posted.event, "REQUEST_CHANGES");
  assert.equal(posted.commit_id, "abc123");
  assert.match(posted.comments[0].body, /```suggestion\n.*db\.query\("SELECT \* FROM u WHERE e = \?", \[e\]\)/);
  assert.equal(posted.comments[0].line, 1);
});

test("dashboard returns labelled sample stats plus real runs", async () => {
  const d = await (await fetch(base + "/api/dashboard")).json() as { demo: { reviews: number }; yours: number; recent: unknown[] };
  assert.equal(d.demo.reviews, 247);
  assert.ok(d.yours >= 3);
  assert.ok(d.recent.length <= 6);
});

test("webhook: findings outside the diff are summarised, never posted inline (GitHub would reject the review)", async () => {
  patch = "@@ -10,2 +10,2 @@\n context\n-old\n+changed elsewhere";
  const body = JSON.stringify(event);
  calls.length = 0;
  const res = await post("/api/github/webhook", body, { "x-hub-signature-256": sign(body), "x-github-event": "pull_request" });
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as { commented: number }).commented, 0);
  const posted = JSON.parse(calls.find((c) => c.method === "POST")!.body!);
  assert.deepEqual(posted.comments, []);
  assert.equal(posted.event, "COMMENT", "pre-existing issues must not block the PR");
  assert.match(posted.body, /outside the changed lines/);
});

test("malformed URLs and bad profile values return 4xx, never 500", async () => {
  assert.equal((await fetch(base + "/%E0%A4%A")).status, 400);
  assert.equal((await fetch(base + "/..%2f..%2fetc%2fpasswd")).status < 500, true);
  assert.equal((await post("/api/reviews", { source: "sample", profile: "Everything" })).status, 400);
  assert.equal((await post("/api/reviews", { source: "sample", profile: "Security" })).status, 201);
});

test("regression: concurrent fix requests do not lose each other's changes", async () => {
  const r = await (await post("/api/reviews", { source: "sample" })).json() as { id: string; findings: { id: string; fix?: { autoApply: boolean } }[] };
  const fixable = r.findings.filter((f) => f.fix?.autoApply);
  const rs = await Promise.all(fixable.map((f) => post(`/api/reviews/${r.id}/fix`, { ids: [f.id] })));
  assert.ok(rs.every((x) => x.status === 200), "every request succeeds against its own finding");
  const fin = await (await fetch(`${base}/api/reviews/${r.id}`)).json() as { findings: { rule: string }[]; score: number };
  assert.deepEqual(fin.findings.map((f) => f.rule), ["n-plus-one"]);
  assert.equal(fin.score, 91);
});
