/** Review report in three audiences (developer / QA / client) and four export formats. */
import { SEVERITIES, type Finding, type Review } from "./types.js";

export type View = "developer" | "qa" | "client";
export const VIEWS: View[] = ["developer", "qa", "client"];

const grade = (s: number) => (s >= 90 ? "A" : s >= 75 ? "B" : s >= 60 ? "C" : s >= 40 ? "D" : "F");
const verdict = (s: number) => (s >= 90 ? "Ready to ship" : s >= 75 ? "Ship after minor fixes" : s >= 60 ? "Fix before release" : "Do not release yet");
const where = (f: Finding) => `${f.file}:${f.lines.join(", ")}`;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

export function toMarkdown(r: Review, view: View): string {
  const o: string[] = [];
  const date = r.createdAt.slice(0, 10);
  o.push(`# ${r.name}: code review report (${view[0].toUpperCase()}${view.slice(1)} view)`, "", `Generated ${date} · profile: ${r.profile} · source: ${r.source.label}`, "");
  o.push(`**Score ${r.score}/100 (grade ${grade(r.score)}) · ${verdict(r.score)}**`, "");
  o.push("| Security | Quality | Performance | Tests |", "|---|---|---|---|", `| ${r.categories.security} | ${r.categories.quality} | ${r.categories.performance} | ${r.categories.tests} |`, "");

  if (view === "client") {
    o.push("## Summary", "", `We reviewed ${plural(r.files.length, "file")} of ${r.name} (${r.brief}). The code scores ${r.score} out of 100, which means: ${verdict(r.score).toLowerCase()}.`, "");
    o.push(`We found ${plural(r.counts.critical, "critical issue")}, ${plural(r.counts.high, "high-priority issue")} and ${r.counts.medium + r.counts.low} smaller ones.`, "");
    o.push("## What matters most", "");
    for (const f of r.findings.filter((x) => x.severity === "critical" || x.severity === "high")) o.push(`- **${f.title}.** ${f.why}`);
    o.push("", "## Recommended next steps", "", `1. Fix the ${plural(r.counts.critical + r.counts.high, "critical and high-priority issue")} before launch.`, `2. Add automated tests (${plural(r.tests.length, "test")} have been generated to start from).`, "3. Re-run this review after the fixes to confirm the score.");
    return o.join("\n") + "\n";
  }

  if (view === "qa") {
    o.push("## Test cases", "");
    o.push("| ID | Severity | Where | Test to run |", "|---|---|---|---|");
    for (const f of r.findings) o.push(`| ${f.id} | ${f.severity} | ${where(f)} | ${f.testName ?? "Verify the fix manually"} |`);
    o.push("", "## Generated Jest files", "");
    for (const t of r.tests) o.push(`- \`${t.name}\` (${t.kind}) for ${t.finding}`);
    o.push("", "## Release gate", "", `- [ ] No critical findings open (now ${r.counts.critical})`, `- [ ] No high findings open (now ${r.counts.high})`, `- [ ] Score at least 75 (now ${r.score})`, `- [ ] Test files present in the repository (${r.hasTestFiles ? "yes" : "no"})`);
    return o.join("\n") + "\n";
  }

  o.push("## Findings", "");
  for (const sev of SEVERITIES) {
    for (const f of r.findings.filter((x) => x.severity === sev)) {
      o.push(`### ${f.id} · ${f.severity.toUpperCase()} · ${f.title}`, "", `\`${where(f)}\` · ${f.category} · found by ${f.agent}`, "", f.message, "", `**Why it matters:** ${f.why}`, "");
      if (f.fix) o.push("**Suggested change**", "", "```diff", ...f.fix.before.split("\n").map((l) => "- " + l), ...f.fix.after.split("\n").map((l) => "+ " + l), "```", "", f.fix.autoApply ? "_Can be applied automatically._" : "_Needs a manual change._", "");
      else o.push("_No automatic fix. Needs a design change._", "");
      if (f.refs.length) o.push("References: " + f.refs.map((x) => (x.url ? `[${x.label}](${x.url})` : x.label)).join(" · "), "");
    }
  }
  o.push("## Method", "", `Static analysis with the TypeScript compiler AST over ${plural(r.files.length, "file")}, ${plural(r.functions.length, "function")}. Findings are deterministic and repeatable. Scoring: critical −15, high −6, medium −4, low −2 per finding; −5 when the project has no tests.`);
  return o.join("\n") + "\n";
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Small markdown subset (headings, bold, code, tables, lists, diff blocks) to HTML. Enough for our own output. */
export function toHtml(r: Review, view: View): string {
  const lines = toMarkdown(r, view).split("\n");
  const out: string[] = [];
  let code = false, table = false, list = false;
  const inline = (t: string) => esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`(.+?)`/g, "<code>$1</code>").replace(/_(.+?)_/g, "<i>$1</i>").replace(/\[(.+?)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2">$1</a>');
  for (const l of lines) {
    if (l.startsWith("```")) { out.push(code ? "</pre>" : '<pre class="diff">'); code = !code; continue; }
    if (code) { out.push(`<span class="${l.startsWith("- ") ? "del" : l.startsWith("+ ") ? "add" : ""}">${esc(l)}</span>`); continue; }
    if (table && !l.startsWith("|")) { out.push("</table>"); table = false; }
    if (list && !/^(- |\d+\. )/.test(l)) { out.push("</ul>"); list = false; }
    if (l.startsWith("|")) { if (/^\|[-| ]+\|$/.test(l)) continue; const cells = l.split("|").slice(1, -1).map((c) => c.trim()); if (!table) { out.push("<table>"); out.push("<tr>" + cells.map((c) => `<th>${inline(c)}</th>`).join("") + "</tr>"); table = true; } else out.push("<tr>" + cells.map((c) => `<td>${inline(c)}</td>`).join("") + "</tr>"); continue; }
    const h = l.match(/^(#{1,3}) (.*)/);
    if (h) { out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); continue; }
    if (/^(- |\d+\. )/.test(l)) { if (!list) { out.push("<ul>"); list = true; } out.push(`<li>${inline(l.replace(/^(- |\d+\. )/, ""))}</li>`); continue; }
    if (l.trim()) out.push(`<p>${inline(l)}</p>`);
  }
  if (table) out.push("</table>"); if (list) out.push("</ul>");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(r.name)} review</title><style>body{font:14px/1.55 -apple-system,Segoe UI,Arial,sans-serif;max-width:820px;margin:32px auto;padding:0 18px;color:#1a2030}h1{font:400 28px Georgia,serif}h3{margin-top:26px}code{background:#f1f2f5;padding:1px 5px;border-radius:4px}table{border-collapse:collapse;margin:10px 0}td,th{border:1px solid #dcdfe4;padding:5px 10px;text-align:left}pre.diff{background:#0f1423;color:#cfd6e6;padding:12px;border-radius:8px;overflow:auto;font-size:12px}pre.diff span{display:block;white-space:pre-wrap}.del{color:#ff8e8e}.add{color:#6fe0a8}@media print{body{margin:0}}</style></head><body>${out.join("\n")}</body></html>`;
}

const csv = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
const PRIORITY: Record<string, string> = { critical: "Highest", high: "High", medium: "Medium", low: "Low" };

/** CSV that Jira's "Import issues from CSV" and Linear's CSV importer accept (Summary, Description, Priority, Labels). */
export function toIssuesCsv(r: Review): string {
  const rows = [["Summary", "Description", "Priority", "Labels", "Issue Type"].map(csv).join(",")];
  for (const f of r.findings) {
    const desc = `${f.message}\n\nWhy it matters: ${f.why}\n\nLocation: ${where(f)}` + (f.fix ? `\n\nSuggested change:\n- ${f.fix.before}\n+ ${f.fix.after}` : "");
    rows.push([`[${f.id}] ${f.title}`, desc, PRIORITY[f.severity], `${f.category},codereview-ai`, "Bug"].map(csv).join(","));
  }
  return rows.join("\n") + "\n";
}
