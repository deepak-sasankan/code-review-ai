/** HTTP API and static file server (node:http only, no framework). */
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { applyFixes, isCode, runReview, type ReviewInput } from "../analyzer/index.js";
import { toHtml, toIssuesCsv, toMarkdown, VIEWS, type View } from "../analyzer/report.js";
import { DEMO_HISTORY, DEMO_TREND, SAMPLE_META, loadSample } from "../analyzer/sample.js";
import type { Review, SourceFile } from "../analyzer/types.js";
import { PullRequestBot, parsePrEvent, verifySignature, type Fetch } from "../github/bot.js";
import { importRepo } from "../github/import.js";
import { Store } from "./store.js";

const MAX_BODY = 4 * 1024 * 1024;
const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png" };

class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }
const bad = (m: string) => new HttpError(400, m);

function raw(req: IncomingMessage): Promise<string> {
  return new Promise((ok, fail) => {
    const chunks: Buffer[] = []; let size = 0;
    let over = false; // keep draining (and discarding) the upload so the 413 response can be delivered instead of a reset connection
    req.on("data", (c: Buffer) => { size += c.length; if (over) return; if (size > MAX_BODY) { over = true; chunks.length = 0; fail(new HttpError(413, "body too large")); } else chunks.push(c); });
    req.on("end", () => ok(Buffer.concat(chunks).toString("utf8")));
    req.on("error", fail);
  });
}
const parse = (text: string): Record<string, unknown> => { if (!text) return {}; try { const v = JSON.parse(text); if (typeof v !== "object" || v === null || Array.isArray(v)) throw 0; return v as Record<string, unknown>; } catch { throw bad("body must be a JSON object"); } };

function str(o: Record<string, unknown>, k: string, min: number, max: number, fallback?: string): string {
  const v = o[k];
  if (v === undefined && fallback !== undefined) return fallback;
  if (typeof v !== "string" || v.trim().length < min || v.length > max) throw bad(`${k} must be a string of ${min}–${max} characters`);
  return v.trim();
}

function filesOf(v: unknown): SourceFile[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > 300) throw bad("files must be a list of 1–300 { path, content } objects");
  return v.map((f) => {
    if (!f || typeof f.path !== "string" || typeof f.content !== "string" || f.path.includes("..") || f.path.startsWith("/") || f.content.length > 400_000) throw bad("each file needs a relative path and content under 400 KB");
    return { path: f.path.replace(/\\/g, "/"), content: f.content };
  });
}

export interface AppOptions { dataDir: string; webDir?: string; fetchImpl?: Fetch; githubToken?: string; webhookSecret?: string }

export function createApp(opts: AppOptions): Server {
  const store = new Store(opts.dataDir);
  const webDir = resolve(opts.webDir ?? "dist/web");
  const fetchImpl: Fetch = opts.fetchImpl ?? ((url, init) => fetch(url, init) as ReturnType<Fetch>);
  const json = (res: ServerResponse, status: number, data: unknown) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(data)); };
  const review = (id: string): Review => { const r = store.get(id); if (!r) throw new HttpError(404, "review not found"); return r; };

  async function api(req: IncomingMessage, res: ServerResponse, path: string[], url: URL) {
    const m = req.method ?? "GET";
    if (m === "GET" && path[0] === "health") return json(res, 200, { ok: true, github: !!opts.githubToken });
    if (m === "GET" && path[0] === "sample") return json(res, 200, { meta: SAMPLE_META, files: loadSample() });
    if (m === "GET" && path[0] === "dashboard") {
      const mine = store.list();
      return json(res, 200, { demo: { reviews: 247, issues: 1842, avgScore: 72, critical: 23 }, yours: mine.length, trend: DEMO_TREND,
        recent: [...mine.slice(0, 3).map((r) => ({ name: r.name, score: r.score, findings: r.findings, when: r.createdAt.slice(0, 10), id: r.id })), ...DEMO_HISTORY.filter((h) => !mine.some((r) => r.name === h.name)).map((h) => ({ ...h, id: null }))].slice(0, 6) });
    }

    if (m === "POST" && path[0] === "github" && path[1] === "webhook") {
      if (!opts.webhookSecret || !opts.githubToken) throw new HttpError(501, "set GITHUB_WEBHOOK_SECRET and GITHUB_TOKEN to enable the pull-request bot");
      const text = await raw(req);
      if (!verifySignature(opts.webhookSecret, text, req.headers["x-hub-signature-256"] as string | undefined)) throw new HttpError(401, "bad signature");
      const ref = parsePrEvent(req.headers["x-github-event"] as string | undefined, parse(text));
      if (!ref) return json(res, 202, { ignored: true });
      const out = await new PullRequestBot(opts.githubToken, fetchImpl).review(ref);
      return json(res, 200, { reviewed: true, findings: out.findings.length, score: out.score, commented: out.commented });
    }
    if (path[0] !== "reviews") throw new HttpError(404, "not found");

    if (path.length === 1 && m === "GET") return json(res, 200, store.list());
    if (path.length === 1 && m === "POST") {
      const b = parse(await raw(req));
      const kind = b.source === "github" ? "github" : b.source === "sample" ? "sample" : "files";
      let files: SourceFile[]; let label: string; let branch: string | undefined;
      if (kind === "sample") { files = loadSample(); label = "Bundled sample project"; }
      else if (kind === "github") {
        try { const r = await importRepo(str(b, "repo", 3, 200), fetchImpl, opts.githubToken, typeof b.ref === "string" ? b.ref : undefined); files = r.files; label = r.label; branch = r.branch; }
        catch (e) { throw bad((e as Error).message); }
        if (!files.length) throw bad("no JavaScript or TypeScript files found in that repository");
      } else { files = filesOf(b.files); label = `${files.length} uploaded file(s)`; }
      if (!files.some((f) => isCode(f.path))) throw bad("no JavaScript or TypeScript files to review");
      const name = str(b, "name", 1, 80, kind === "sample" ? SAMPLE_META.name : "Untitled review");
      const input: ReviewInput = { name, brief: str(b, "brief", 0, 2000, ""), projectType: str(b, "projectType", 0, 60, "Web application"), profile: ["Full review", "Security", "Performance"].includes(String(b.profile ?? "Full review")) ? String(b.profile ?? "Full review") : (() => { throw bad("profile must be Full review, Security or Performance"); })(), priority: str(b, "priority", 0, 40, "Balanced"),
        stack: Array.isArray(b.stack) ? b.stack.filter((s): s is string => typeof s === "string").slice(0, 12) : [], source: { kind, label, branch }, files };
      const r = runReview(store.newId(name), input);
      store.save(r);
      return json(res, 201, r);
    }
    // Receive the body BEFORE loading the review so that load → modify → save has no await in between;
    // otherwise two concurrent fix requests start from the same files and the second erases the first.
    const pre = m === "POST" && path[2] === "fix" ? parse(await raw(req)) : {};
    const r = review(path[1]);
    const act = path[2];
    if (m === "GET" && !act) return json(res, 200, r);

    if (m === "GET" && act === "export") {
      const view = (url.searchParams.get("view") ?? "developer") as View;
      if (!VIEWS.includes(view)) throw bad("view must be developer, qa or client");
      const fmt = url.searchParams.get("format") ?? "md";
      const base = `${r.name.replace(/[^A-Za-z0-9]+/g, "-")}-review-${view}`;
      if (fmt === "md") { res.writeHead(200, { "content-type": "text/markdown; charset=utf-8", "content-disposition": `attachment; filename="${base}.md"` }); return void res.end(toMarkdown(r, view)); }
      if (fmt === "html") { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return void res.end(toHtml(r, view)); }
      if (fmt === "doc") { res.writeHead(200, { "content-type": "application/msword", "content-disposition": `attachment; filename="${base}.doc"` }); return void res.end(toHtml(r, view)); }
      if (fmt === "csv") { res.writeHead(200, { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${r.name.replace(/[^A-Za-z0-9]+/g, "-")}-issues.csv"` }); return void res.end(toIssuesCsv(r)); }
      throw bad("format must be md, html, doc or csv");
    }
    if (m === "GET" && act === "tests") { res.writeHead(200, { "content-type": "application/json" }); return void res.end(JSON.stringify(r.tests)); }

    if (m === "POST" && act === "fix") {
      const b = pre;
      const ids = b.all === true ? r.findings.map((f) => f.id) : Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === "string") : [];
      if (!ids.length) throw bad("pass { ids: [...] } or { all: true }");
      const chosen = r.findings.filter((f) => ids.includes(f.id));
      if (chosen.length !== new Set(ids).size) throw bad("unknown or already fixed finding id: reload the review");
      const out = applyFixes(r.files, chosen);
      if (!out.applied.length) throw bad("none of those findings has an automatic fix");
      const next = runReview(r.id, { name: r.name, brief: r.brief, projectType: r.projectType, profile: r.profile, stack: r.stack, priority: r.priority, source: r.source, files: out.files }, new Date(r.createdAt));
      store.save(next);
      return json(res, 200, { review: next, applied: out.applied, skipped: out.skipped, scoreBefore: r.score, scoreAfter: next.score });
    }
    throw new HttpError(404, "not found");
  }

  function serveStatic(res: ServerResponse, pathname: string) {
    let decoded: string;
    try { decoded = decodeURIComponent(pathname); } catch { res.writeHead(400); return void res.end("bad request"); }
    const rel = normalize(decoded).replace(/^([/\\])+/, "");
    let file = join(webDir, rel || "index.html");
    if (!file.startsWith(webDir)) { res.writeHead(403); return void res.end("forbidden"); }
    if (!existsSync(file) || statSync(file).isDirectory()) file = join(webDir, "index.html");
    if (!existsSync(file)) { res.writeHead(404); return void res.end("not built: run npm run build"); }
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(readFileSync(file));
  }

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname.startsWith("/api/")) return await api(req, res, url.pathname.slice(5).split("/").filter(Boolean), url);
      if (req.method !== "GET") throw new HttpError(405, "method not allowed");
      serveStatic(res, url.pathname);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(e);
      res.headersSent || json(res, status, { error: status === 500 ? "internal error" : (e as Error).message });
    }
  });
}
