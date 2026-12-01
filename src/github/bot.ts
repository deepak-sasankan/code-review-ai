/**
 * GitHub pull-request bot: verifies webhooks, reviews the changed files of a PR and posts the
 * findings as a single review with inline comments (including one-click "suggestion" blocks).
 * Network access goes through an injectable fetch so everything is testable without GitHub.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { analyze, isCode, isTestFile, scoreOf } from "../analyzer/index.js";
import type { Finding, SourceFile } from "../analyzer/types.js";

export type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

export function verifySignature(secret: string, rawBody: string, header: string | undefined): boolean {
  if (!header?.startsWith("sha256=")) return false;
  const expected = Buffer.from("sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex"));
  const given = Buffer.from(header);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export interface PrRef { owner: string; repo: string; number: number; headSha: string }

export function parsePrEvent(event: string | undefined, payload: any): PrRef | undefined {
  if (event !== "pull_request") return undefined;
  if (!["opened", "synchronize", "reopened"].includes(payload?.action)) return undefined;
  const pr = payload.pull_request;
  if (!pr || pr.draft) return undefined;
  const [owner, repo] = String(payload.repository?.full_name ?? "").split("/");
  if (!owner || !repo) return undefined;
  return { owner, repo, number: pr.number, headSha: pr.head?.sha };
}

const SEV_ICON = { critical: "🔴", high: "🟠", medium: "🟡", low: "🔵" } as const;

export function commentFor(f: Finding, fileContent: string): { path: string; line: number; side: "RIGHT"; body: string } {
  const lines = fileContent.split("\n");
  let body = `${SEV_ICON[f.severity]} **${f.severity.toUpperCase()} · ${f.title}**\n\n${f.message}\n\n_${f.why}_`;
  // GitHub suggestion blocks replace the commented line, so only offer one when the fix touches that single line.
  if (f.fix?.autoApply && f.fix.edits.length === 1 && !f.fix.after.includes("\n") && !f.fix.before.includes("\n") && lines[f.line - 1] === f.fix.before) body += "\n\n```suggestion\n" + f.fix.after + "\n```";
  else if (f.fix) body += "\n\nSuggested change:\n```diff\n" + f.fix.before.split("\n").map((l) => "- " + l).join("\n") + "\n" + f.fix.after.split("\n").map((l) => "+ " + l).join("\n") + "\n```";
  body += `\n\n<sub>${f.refs.map((r) => r.label).join(" · ")} · CodeReview AI</sub>`;
  return { path: f.file, line: f.line, side: "RIGHT", body };
}

export class PullRequestBot {
  constructor(private token: string, private fetchImpl: Fetch, private api = "https://api.github.com") {}

  private async gh(path: string, init?: { method?: string; body?: unknown; accept?: string }): Promise<any> {
    const res = await this.fetchImpl(this.api + path, {
      method: init?.method ?? "GET",
      headers: { authorization: `Bearer ${this.token}`, accept: init?.accept ?? "application/vnd.github+json", "x-github-api-version": "2022-11-28", "content-type": "application/json", "user-agent": "codereview-ai" },
      body: init?.body ? JSON.stringify(init.body) : undefined,
    });
    if (!res.ok) throw new Error(`GitHub ${init?.method ?? "GET"} ${path} failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
    return res.json();
  }

  async review(pr: PrRef, post = true): Promise<{ score: number; findings: Finding[]; posted: boolean; commented: number }> {
    const changed: { filename: string; status: string }[] = await this.gh(`/repos/${pr.owner}/${pr.repo}/pulls/${pr.number}/files?per_page=100`);
    const wanted = changed.filter((f) => f.status !== "removed" && isCode(f.filename) && !isTestFile(f.filename)).slice(0, 40);
    const files: SourceFile[] = [];
    for (const f of wanted) {
      const meta = await this.gh(`/repos/${pr.owner}/${pr.repo}/contents/${encodeURI(f.filename)}?ref=${pr.headSha}`);
      if (meta?.encoding === "base64" && typeof meta.content === "string") files.push({ path: f.filename, content: Buffer.from(meta.content, "base64").toString("utf8") });
    }
    const { findings } = analyze(files);
    const { score } = scoreOf(findings, true);
    if (!post) return { score, findings, posted: false, commented: 0 };
    const comments = findings.map((f) => commentFor(f, files.find((x) => x.path === f.file)?.content ?? ""));
    const blocking = findings.filter((f) => f.severity === "critical" || f.severity === "high").length;
    const summary = findings.length === 0
      ? `### CodeReview AI\nNo issues found in ${files.length} changed file(s). ✅`
      : `### CodeReview AI\nReviewed ${files.length} changed file(s): **${findings.length} finding(s)**, change score **${score}/100**.\n${blocking ? `${blocking} critical/high issue(s) should be fixed before merging.` : "No blocking issues."}`;
    await this.gh(`/repos/${pr.owner}/${pr.repo}/pulls/${pr.number}/reviews`, { method: "POST", body: { commit_id: pr.headSha, body: summary, event: blocking ? "REQUEST_CHANGES" : "COMMENT", comments } });
    return { score, findings, posted: true, commented: comments.length };
  }
}
