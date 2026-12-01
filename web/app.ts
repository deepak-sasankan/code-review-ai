import type { Finding, Review, Severity, SourceFile } from "../src/analyzer/types.js";

const SEV: Severity[] = ["critical", "high", "medium", "low"];
const STEPS = ["Setup", "Upload", "AI Analysis", "Code Review", "Report", "Export"];
const STACKS = ["Node.js", "Express", "React", "Next.js", "TypeScript", "MySQL", "PostgreSQL", "MongoDB"];
const PROFILES = [["Full review", "Security, quality, performance and tests"], ["Security", "Injection, secrets, access control"], ["Performance", "Queries, loops, unbounded work"]] as const;

interface Dash { demo: { reviews: number; issues: number; avgScore: number; critical: number }; yours: number; trend: number[]; recent: { name: string; score: number; findings: number; when: string; id: string | null }[] }
interface State {
  view: "home" | "wizard"; step: number; max: number; dash?: Dash; review?: Review; busy: boolean; error: string;
  setup: { name: string; brief: string; projectType: string; profile: string; stack: string[]; priority: string };
  source: "sample" | "files" | "github"; files: SourceFile[]; repo: string;
  shown: number; timer?: number; file: string; sel?: string; sevOn: Set<Severity>; showTest: boolean; reportView: "developer" | "qa" | "client";
}
const S: State = { view: "home", step: 0, max: 0, busy: false, error: "", setup: { name: "KaariKala API", brief: "Marketplace backend for artisans and buyers. User accounts, orders and notifications. Review before launch.", projectType: "Node.js REST API", profile: "Full review", stack: ["Node.js", "Express", "MySQL"], priority: "Security first" },
  source: "sample", files: [], repo: "", shown: 0, file: "", sevOn: new Set(SEV), showTest: false, reportView: "developer" };

const $ = (s: string) => document.querySelector(s) as HTMLElement;
const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const cls = (n: number) => (n >= 75 ? "s-hi" : n >= 50 ? "s-mid" : "s-lo");

async function api<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch("/api" + path, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? "request failed");
  return j as T;
}
function toast(msg: string) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); setTimeout(() => t.classList.remove("show"), 2600); }
function pill(text: string, on = false) { $("#pill-text").textContent = text; $("#pill").className = "pill" + (on ? " on" : ""); }

function go(step: number) { clearInterval(S.timer); S.step = step; S.max = Math.max(S.max, step); S.view = "wizard"; if (step === 2) startAnimation(); render(); }

function stepper() {
  const el = $("#stepper"); el.hidden = S.view === "home";
  el.innerHTML = STEPS.map((n, i) => `<button class="step ${i < S.step ? "done" : i === S.step ? "now" : ""}" data-step="${i}" ${i > S.max ? "disabled" : ""}><span class="c">${i < S.step ? "✓" : i + 1}</span>${n}</button>${i < STEPS.length - 1 ? `<span class="bar ${i < S.step ? "done" : ""}"></span>` : ""}`).join("");
}

function spark(v: number[]) {
  const w = 220, h = 50, mx = Math.max(...v), mn = Math.min(...v);
  const pts = v.map((x, i) => `${(i / (v.length - 1)) * w},${h - 4 - ((x - mn) / (mx - mn || 1)) * (h - 8)}`).join(" ");
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="56" role="img" aria-label="Quality trend"><polyline fill="none" stroke="#0f7b5f" stroke-width="2" points="${pts}"/></svg>`;
}

function home() {
  const d = S.dash;
  if (!d) return `<p class="note">Loading…</p>`;
  return `<div class="hero"><span class="kicker">AST-based code review</span><h1>Review code like a <i>senior engineer</i> would</h1><p>Upload a project or paste a GitHub repo. Get findings with the exact line, a plain-English reason, a one-click fix and a test to prove it.</p>
  <p style="margin-top:16px"><button class="btn primary" data-act="new">New review</button> <button class="btn" data-act="try-sample">Try the sample project</button></p></div>
  <div class="stats"><div class="stat"><small>Reviews</small><b>${d.demo.reviews + d.yours}</b></div><div class="stat"><small>Issues found</small><b>${d.demo.issues.toLocaleString()}</b></div><div class="stat"><small>Avg. quality score</small><b>${d.demo.avgScore}</b></div><div class="stat"><small>Critical issues</small><b>${d.demo.critical}</b></div></div>
  <p class="note">The four totals and the quality trend are sample data for the demo. Rows below with “Open” are your own runs on this server.</p>
  <div class="grid2" style="grid-template-columns:2fr 1fr"><div class="card"><div class="tag">Recent reviews</div><table><tr><th>Project</th><th>Findings</th><th>Score</th><th>When</th><th></th></tr>${d.recent.map((r) => `<tr><td>${esc(r.name)}</td><td>${r.findings}</td><td><span class="score ${cls(r.score)}">${r.score}</span></td><td>${esc(r.when)}</td><td>${r.id ? `<button class="btn small" data-open="${esc(r.id)}">Open</button>` : '<span class="note">sample</span>'}</td></tr>`).join("")}</table></div>
  <div class="card"><div class="tag">Quality trend (sample)</div>${spark(d.trend)}<p class="note">Average score over the last 7 reviews.</p></div></div>`;
}

function setup() {
  const s = S.setup;
  return `<div class="hero"><span class="kicker">Step 1 · Setup</span><h1>Tell us about the project</h1><p>The profile decides what is checked. The brief appears in the report.</p></div>
  <div class="card narrow"><label class="f">Project name</label><input id="f-name" value="${esc(s.name)}" maxlength="80">
  <label class="f">Brief</label><textarea id="f-brief" maxlength="2000">${esc(s.brief)}</textarea>
  <div class="row"><div><label class="f">Project type</label><select id="f-type">${["Node.js REST API", "Web application", "Library", "Mobile backend"].map((t) => `<option ${t === s.projectType ? "selected" : ""}>${t}</option>`).join("")}</select></div>
  <div><label class="f">Priority</label><select id="f-prio">${["Security first", "Performance first", "Balanced"].map((t) => `<option ${t === s.priority ? "selected" : ""}>${t}</option>`).join("")}</select></div></div>
  <label class="f">Review profile</label><div class="seg">${PROFILES.map(([n, d]) => `<button data-profile="${n}" class="${s.profile === n ? "sel" : ""}"><b>${n}</b><small>${d}</small></button>`).join("")}</div>
  <label class="f">Tech stack</label><div class="chips">${STACKS.map((t) => `<button class="chip ${s.stack.includes(t) ? "sel" : ""}" data-stack="${t}">${t}</button>`).join("")}</div></div>
  <div class="footer"><span>Nothing is uploaded until step 2.</span><button class="btn primary" data-act="to-upload">Continue →</button></div>`;
}

function upload() {
  const n = S.source === "sample" ? "bundled sample project" : S.source === "files" ? `${S.files.length} file(s)` : S.repo || "a repository";
  return `<div class="hero"><span class="kicker">Step 2 · Upload</span><h1>Add the code</h1><p>JavaScript and TypeScript files. Files stay on this server and are never sent to a model.</p></div>
  <div class="grid2"><div class="card"><div class="seg">${(["sample", "files", "github"] as const).map((k) => `<button data-source="${k}" class="${S.source === k ? "sel" : ""}"><b>${k === "sample" ? "Sample project" : k === "files" ? "Upload files" : "GitHub repo"}</b><small>${k === "sample" ? "KaariKala API, 5 files, 8 seeded issues" : k === "files" ? "Pick or drop .js .ts .jsx .tsx" : "owner/repo or URL"}</small></button>`).join("")}</div>
  ${S.source === "files" ? `<div class="drop" id="drop" style="margin-top:12px"><b>Drop files here</b> or <input id="picker" type="file" multiple accept=".js,.jsx,.ts,.tsx,.mjs,.cjs" style="max-width:240px"></div>` : ""}
  ${S.source === "github" ? `<label class="f">Repository</label><input id="f-repo" placeholder="owner/repo or https://github.com/owner/repo" value="${esc(S.repo)}"><p class="note">Public repos work without a token. Private repos need GITHUB_TOKEN on the server.</p>` : ""}
  ${S.source === "sample" ? `<p class="note" style="margin-top:12px">A small Express service with the kinds of mistakes real reviews find: SQL built from strings, a plain-text password, a committed secret, a query inside a loop.</p>` : ""}
  ${S.error ? `<div class="err">${esc(S.error)}</div>` : ""}</div>
  <div class="card"><div class="tag">Files to review</div><div class="tree">${S.source === "files" && S.files.length ? S.files.map((f) => `<div><span>${esc(f.path)}</span><span class="note">${f.content.split("\n").length} lines</span></div>`).join("") : `<p class="note">${S.source === "files" ? "No files yet." : `Ready to review ${esc(n)}.`}</p>`}</div></div></div>
  <div class="footer"><button class="btn" data-go-step="0">← Back</button><button class="btn primary" data-act="analyze" ${S.busy || (S.source === "files" && !S.files.length) ? "disabled" : ""}>${S.busy ? "Analysing…" : "Start analysis →"}</button></div>`;
}

function startAnimation() {
  S.shown = 0;
  const total = S.review?.log.length ?? 0;
  S.timer = window.setInterval(() => { if (S.shown >= total) { clearInterval(S.timer); } else S.shown++; if (S.step === 2) renderAnalysis(); }, 330);
}
function analysisHtml() {
  const r = S.review!; const total = r.log.length; const done = S.shown >= total;
  const k = Math.floor((S.shown / total) * r.agents.length);
  return `<div class="hero"><span class="kicker">Step 3 · AI Analysis</span><h1>${done ? "Analysis complete" : "Eight reviewers at work"}</h1><p>${done ? `${r.findings.length} finding(s) across ${r.files.length} file(s). Score ${r.score}/100.` : "Each reviewer reports as it finishes."}</p></div>
  <div class="agents">${r.agents.map((a, i) => `<div class="agent ${i < k || done ? "done" : i === k ? "run" : ""}"><span class="st">${i < k || done ? "✓" : i === k ? "…" : ""}</span><span class="tag">${i + 1}</span><b>${esc(a.name)}</b><small>${i < k || done ? esc(a.result) : i === k ? "working" : "waiting"}</small></div>`).join("")}</div>
  <div class="big"><i style="width:${Math.round((S.shown / total) * 100)}%"></i></div>
  <div class="term">${r.log.slice(0, S.shown).map((l) => `<div class="l"><span class="t">${esc(l.at)}</span><span class="ag-${l.agent}">[${esc(l.agent)}]</span> ${esc(l.text)}</div>`).join("")}</div>
  <p class="note">The analysis itself takes milliseconds. This screen replays its log at a readable pace.</p>
  <div class="footer"><span>${r.counts.critical} critical · ${r.counts.high} high · ${r.counts.medium} medium · ${r.counts.low} low</span><span><button class="btn small" data-act="skip" ${done ? "hidden" : ""}>Skip</button> <button class="btn primary" data-go-step="3" ${done ? "" : "disabled"}>Open code review →</button></span></div>`;
}
function renderAnalysis() { if (S.step === 2) $("#view").innerHTML = analysisHtml(); }

function highlight(line: string): string {
  const re = /(\/\/.*$)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`)|\b(const|let|var|function|async|await|return|if|else|for|of|while|try|catch|throw|new|require|module|exports|import|from|export)\b|\b(\d+)\b/g;
  let out = "", last = 0;
  for (const m of line.matchAll(re)) {
    out += esc(line.slice(last, m.index));
    const c = m[1] ? "c" : m[2] ? "s" : m[3] ? "k" : "nm";
    out += `<span class="${c}">${esc(m[0])}</span>`;
    last = m.index! + m[0].length;
  }
  return out + esc(line.slice(last));
}

function reviewHtml() {
  const r = S.review!;
  if (!S.file || !r.files.some((f) => f.path === S.file)) S.file = r.findings[0]?.file ?? r.files[0].path;
  const file = r.files.find((f) => f.path === S.file)!;
  const list = r.findings.filter((f) => S.sevOn.has(f.severity));
  const sel = r.findings.find((f) => f.id === S.sel);
  const fixable = r.findings.filter((f) => f.fix?.autoApply).length;
  const lineMap = new Map<number, Finding[]>();
  for (const f of r.findings.filter((x) => x.file === S.file && S.sevOn.has(x.severity))) for (const l of f.lines) lineMap.set(l, [...(lineMap.get(l) ?? []), f]);
  const lines = file.content.split("\n");
  const color = (f: Finding) => `var(--${f.severity === "critical" ? "crit" : f.severity === "medium" ? "med" : f.severity})`;
  const test = sel ? r.tests.find((t) => t.finding === sel.id) : undefined;
  return `<div class="ctx"><span class="tag">${esc(r.name)} · score</span> <span class="score ${cls(r.score)}">${r.score}</span> <span class="note">${r.counts.critical} critical · ${r.counts.high} high · ${r.counts.medium} medium · ${r.counts.low} low</span> <button class="btn small primary" data-act="fix-all" ${fixable ? "" : "disabled"}>Apply all automatic fixes (${fixable})</button></div>
  <div class="review"><div class="files"><div class="tag" style="padding:4px 7px">Files</div>${r.files.map((f) => { const n = r.findings.filter((x) => x.file === f.path).length; return `<button data-file="${esc(f.path)}" class="${f.path === S.file ? "sel" : ""}"><span>${esc(f.path.split("/").slice(-2).join("/"))}</span>${n ? `<span class="badge b-${r.findings.filter((x) => x.file === f.path)[0].severity}">${n}</span>` : ""}</button>`; }).join("")}</div>
  <div class="code" aria-label="Source of ${esc(S.file)}">${lines.map((t, i) => { const hits = lineMap.get(i + 1) ?? []; const cur = sel && sel.file === S.file && sel.lines.includes(i + 1); return `<div class="ln ${hits.length ? "hit" : ""} ${cur ? "cur" : ""}"><span class="g" ${hits.length ? `data-pick="${hits[0].id}" title="${esc(hits[0].title)}"` : ""}>${hits.length ? `<i style="background:${color(hits[0])}"></i>` : ""}</span><span class="n">${i + 1}</span><span class="tx">${highlight(t)}</span></div>`; }).join("")}</div>
  <div class="side"><div class="flt">${SEV.map((s) => `<button class="chip ${S.sevOn.has(s) ? "sel" : ""}" data-sev="${s}">${s} ${r.counts[s]}</button>`).join("")}</div>
  ${list.map((f) => `<button class="fi ${f.id === S.sel ? "sel" : ""}" data-pick="${f.id}"><span class="badge b-${f.severity}">${f.severity[0].toUpperCase()}</span> <b>${esc(f.title)}</b><small>${esc(f.file)}:${f.lines.join(",")}</small></button>`).join("") || `<p class="note">${r.findings.length ? "No findings match the filter." : "No findings. Clean review."}</p>`}
  ${sel ? `<div class="detail" style="margin-top:12px;border-top:1px solid var(--line);padding-top:10px"><div class="tag">${sel.id} · ${sel.category} · found by ${sel.agent}</div><h4>${esc(sel.title)}</h4><p>${esc(sel.message)}</p><p class="why"><b>Why it matters.</b> ${esc(sel.why)}</p>
  ${sel.fix ? `<div class="tag">Suggested change</div><div class="diff">${sel.fix.before.split("\n").map((l) => `<div class="del">- ${esc(l)}</div>`).join("")}${sel.fix.after.split("\n").map((l) => `<div class="add">+ ${esc(l)}</div>`).join("")}</div>` : `<p class="note">No automatic fix. This needs a design change (for example one batched query).</p>`}
  <p><button class="btn good small" data-act="fix-one" ${sel.fix?.autoApply ? "" : "disabled"}>Apply fix</button> <button class="btn small" data-act="toggle-test" ${test ? "" : "disabled"}>${S.showTest ? "Hide" : "Generate"} Jest test</button></p>
  ${S.showTest && test ? `<div class="tag">${esc(test.name)}</div><div class="diff"><div>${esc(test.code).replace(/\n/g, "</div><div>")}</div></div><button class="btn small" data-act="copy-test">Copy</button>` : ""}
  <div class="refs">${sel.refs.map((x) => (x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.label)}</a>` : esc(x.label))).join("")}</div></div>` : ""}</div></div>
  <div class="footer"><button class="btn" data-go-step="2">← Analysis</button><span>${r.confidence ? `Fix confidence ${Math.round(r.confidence * 100)}%` : ""}</span><button class="btn primary" data-go-step="4">Generate report →</button></div>`;
}

function report() {
  const r = S.review!;
  return `<div class="hero"><span class="kicker">Step 5 · Report</span><h1>One review, three audiences</h1><p>Developers get diffs, QA gets test cases and a release gate, clients get a plain-language summary.</p></div>
  <div class="tabs">${(["developer", "qa", "client"] as const).map((v) => `<button class="chip ${S.reportView === v ? "sel" : ""}" data-rv="${v}">${v === "qa" ? "QA" : v[0].toUpperCase() + v.slice(1)}</button>`).join("")}</div>
  <iframe class="rep" title="Report preview" src="/api/reviews/${r.id}/export?view=${S.reportView}&format=html"></iframe>
  <div class="footer"><button class="btn" data-go-step="3">← Code review</button><button class="btn primary" data-go-step="5">Export →</button></div>`;
}

function exportStep() {
  const r = S.review!; const u = (f: string, v = S.reportView) => `/api/reviews/${r.id}/export?view=${v}&format=${f}`;
  return `<div class="card done-banner"><span class="kicker">Review complete</span><h2>${esc(r.name)}: ${r.score}/100</h2><p class="note">${r.findings.length} open finding(s) · ${r.tests.length} generated test(s)</p>
  <div class="cat">${(["security", "quality", "performance", "tests"] as const).map((c) => `<div><span class="tag">${c}</span><br><b>${r.categories[c]}</b></div>`).join("")}</div></div>
  <div class="exp"><a href="${u("html")}" target="_blank" rel="noopener"><b>PDF</b><small>Opens the report; use Print → Save as PDF</small></a><a href="${u("doc")}"><b>Word (.doc)</b><small>Opens in Microsoft Word</small></a><a href="${u("md")}"><b>Markdown</b><small>For READMEs and wikis</small></a><a href="${u("csv")}"><b>Jira / Linear (CSV)</b><small>One issue per finding</small></a></div>
  <div class="card"><div class="tag">Review every pull request automatically</div><p>Point a GitHub webhook (event: Pull requests) at <code>/api/github/webhook</code> and start the server with <code>GITHUB_TOKEN</code> and <code>GITHUB_WEBHOOK_SECRET</code>. The bot posts one review per PR with inline comments and one-click suggestions.</p></div>
  <div class="footer"><button class="btn" data-go-step="4">← Report</button><button class="btn primary" data-act="again">Start a new review</button></div>`;
}

function render() {
  stepper();
  const v = $("#view");
  if (S.view === "home") v.innerHTML = home();
  else v.innerHTML = [setup, upload, () => (S.review ? analysisHtml() : ""), () => (S.review ? reviewHtml() : ""), () => (S.review ? report() : ""), () => (S.review ? exportStep() : "")][S.step]();
  pill(S.review && S.view === "wizard" ? `Score ${S.review.score}` : "Ready", !!S.review && S.view === "wizard");
}

async function loadDash() { try { S.dash = await api<Dash>("/dashboard"); } catch { /* shown as loading */ } if (S.view === "home") render(); }

function readFiles(list: FileList | File[]) {
  const ok = [...list].filter((f) => /\.(c|m)?(j|t)sx?$/.test(f.name)).slice(0, 300);
  return Promise.all(ok.map((f) => f.text().then((content) => ({ path: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name, content })))).then((fs) => { S.files = fs; S.error = fs.length ? "" : "Only .js .jsx .ts .tsx files are reviewed."; render(); });
}

async function analyze() {
  S.busy = true; S.error = ""; render();
  try {
    const body: Record<string, unknown> = { ...S.setup, source: S.source };
    if (S.source === "files") body.files = S.files; if (S.source === "github") body.repo = S.repo;
    S.review = await api<Review>("/reviews", body); S.sel = undefined; S.file = ""; S.showTest = false; S.sevOn = new Set(SEV);
    S.busy = false; go(2);
  } catch (e) { S.busy = false; S.error = (e as Error).message; render(); }
}

async function fix(ids?: string[]) {
  const r = S.review!;
  try {
    const out = await api<{ review: Review; applied: string[]; skipped: string[]; scoreBefore: number; scoreAfter: number }>(`/reviews/${r.id}/fix`, ids ? { ids } : { all: true });
    S.review = out.review; S.sel = undefined; S.showTest = false;
    toast(`Applied ${out.applied.length} fix(es): score ${out.scoreBefore} → ${out.scoreAfter}`); render();
  } catch (e) { toast((e as Error).message); }
}

document.addEventListener("click", (ev) => {
  const t = (ev.target as HTMLElement).closest("[data-go],[data-act],[data-step],[data-go-step],[data-profile],[data-stack],[data-source],[data-file],[data-pick],[data-sev],[data-rv],[data-open]") as HTMLElement | null;
  if (!t) return;
  const d = t.dataset;
  if (d.go === "home") { clearInterval(S.timer); S.view = "home"; loadDash(); render(); }
  else if (d.open) { api<Review>(`/reviews/${d.open}`).then((r) => { S.review = r; S.max = 5; S.sel = undefined; S.file = ""; go(3); }).catch((e) => toast(e.message)); }
  else if (d.step !== undefined) go(Number(d.step));
  else if (d.goStep !== undefined) go(Number(d.goStep));
  else if (d.profile) { S.setup.profile = d.profile; render(); }
  else if (d.stack) { const s = S.setup.stack; S.setup.stack = s.includes(d.stack) ? s.filter((x) => x !== d.stack) : [...s, d.stack]; render(); }
  else if (d.source) { S.source = d.source as State["source"]; S.error = ""; render(); }
  else if (d.file) { S.file = d.file; render(); }
  else if (d.pick) { S.sel = d.pick; S.showTest = false; const f = S.review!.findings.find((x) => x.id === d.pick); if (f) S.file = f.file; render(); }
  else if (d.sev) { const s = d.sev as Severity; S.sevOn.has(s) ? S.sevOn.delete(s) : S.sevOn.add(s); render(); }
  else if (d.rv) { S.reportView = d.rv as State["reportView"]; render(); }
  else switch (d.act) {
    case "new": S.max = 0; S.review = undefined; S.view = "wizard"; S.step = 0; render(); break;
    case "try-sample": S.source = "sample"; S.max = 1; S.review = undefined; S.view = "wizard"; S.step = 1; render(); break;
    case "to-upload": { const s = S.setup; s.name = ($("#f-name") as HTMLInputElement).value || s.name; s.brief = ($("#f-brief") as HTMLTextAreaElement).value; s.projectType = ($("#f-type") as HTMLSelectElement).value; s.priority = ($("#f-prio") as HTMLSelectElement).value; go(1); break; }
    case "analyze": { const repo = document.querySelector("#f-repo") as HTMLInputElement | null; if (repo) S.repo = repo.value; void analyze(); break; }
    case "skip": S.shown = S.review!.log.length; clearInterval(S.timer); renderAnalysis(); break;
    case "fix-one": if (S.sel) void fix([S.sel]); break;
    case "fix-all": void fix(); break;
    case "toggle-test": S.showTest = !S.showTest; render(); break;
    case "copy-test": { const c = S.review!.tests.find((x) => x.finding === S.sel); if (c) void navigator.clipboard.writeText(c.code).then(() => toast("Test copied")); break; }
    case "again": S.max = 0; S.review = undefined; S.view = "wizard"; S.step = 0; render(); break;
  }
});
document.addEventListener("change", (ev) => { const el = ev.target as HTMLInputElement; if (el.id === "picker" && el.files) void readFiles(el.files); });
document.addEventListener("dragover", (ev) => { const d = (ev.target as HTMLElement).closest("#drop"); if (d) { ev.preventDefault(); d.classList.add("over"); } });
document.addEventListener("dragleave", (ev) => (ev.target as HTMLElement).closest("#drop")?.classList.remove("over"));
document.addEventListener("drop", (ev) => { const d = (ev.target as HTMLElement).closest("#drop"); if (d && ev.dataTransfer) { ev.preventDefault(); d.classList.remove("over"); void readFiles(ev.dataTransfer.files); } });

render(); void loadDash();
