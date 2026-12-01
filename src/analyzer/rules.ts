/**
 * Detection rules. Every rule works on the TypeScript compiler's AST (which also parses plain
 * JavaScript), so string literals, comments and formatting never cause false positives the way
 * regular-expression linters do.
 */
import ts from "typescript";
import type { AgentId, Category, Edit, Finding, Fix, FnInfo, Severity } from "./types.js";

export type Raw = Omit<Finding, "id">;
export interface Ctx {
  file: string;
  text: string;
  sf: ts.SourceFile;
  /** names of async functions declared anywhere in the project */
  asyncNames: Set<string>;
  exported: Set<string>;
}

const isFn = (n: ts.Node): n is ts.FunctionLikeDeclaration =>
  ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isConstructorDeclaration(n);

export const isAsync = (n: ts.Node): boolean => (ts.canHaveModifiers(n) ? ts.getModifiers(n) : undefined)?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ?? false;

export function fnName(n: ts.FunctionLikeDeclaration): string {
  if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name) return n.name.getText();
  const p = n.parent;
  if (ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p)) return p.name.getText();
  return "(anonymous)";
}

export function enclosingFn(n: ts.Node): ts.FunctionLikeDeclaration | undefined {
  for (let p = n.parent; p; p = p.parent) if (isFn(p)) return p;
  return undefined;
}

export const lineOf = (ctx: Ctx, pos: number): number => ctx.sf.getLineAndCharacterOfPosition(pos).line + 1;

export function applyEdits(text: string, edits: Edit[]): string {
  const seen = new Set<string>();
  const unique = edits.filter((e) => { const k = `${e.start}:${e.end}:${e.text}`; if (seen.has(k)) return false; seen.add(k); return true; });
  const sorted = unique.sort((a, b) => b.start - a.start || b.end - a.end);
  let out = text;
  let limit = Infinity;
  for (const e of sorted) {
    if (e.end > limit) continue; // overlaps an edit that was already applied
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
    limit = e.start;
  }
  return out;
}

function makeFix(ctx: Ctx, edits: Edit[], autoApply = true): Fix {
  if (ctx.text.includes("\r\n")) edits = edits.map((x) => ({ ...x, text: x.text.replace(/\r?\n/g, "\r\n") })); // keep the file's line endings
  const e = edits[0];
  const ls = ctx.text.lastIndexOf("\n", e.start - 1) + 1;
  let le = ctx.text.indexOf("\n", e.end);
  if (le < 0) le = ctx.text.length;
  return { before: ctx.text.slice(ls, le), after: ctx.text.slice(ls, e.start) + e.text + ctx.text.slice(e.end, le), edits, autoApply };
}

interface Spec { rule: string; title: string; severity: Severity; category: Category; agent: AgentId; message: string; why: string; refs: { label: string; url?: string }[]; fix?: Fix; testName?: string }

function mk(ctx: Ctx, node: ts.Node, s: Spec): Raw {
  const line = lineOf(ctx, node.getStart(ctx.sf));
  const fn = enclosingFn(node);
  return { ...s, file: ctx.file, line, lines: [line], endLine: lineOf(ctx, node.getEnd()), fn: fn ? fnName(fn) : undefined };
}

const SQL_WORDS = /\b(select|insert|update|delete)\b[\s\S]*\b(from|into|set|where)\b/i;
const SQL_CALLS = new Set(["query", "execute", "raw", "all", "run", "exec"]);

function flattenConcat(n: ts.Expression, out: ts.Expression[] = []): ts.Expression[] {
  if (ts.isParenthesizedExpression(n)) return flattenConcat(n.expression, out);
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) { flattenConcat(n.left, out); flattenConcat(n.right, out); } else out.push(n);
  return out;
}
const isTextLit = (n: ts.Node): n is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);

/**
 * Rewrites "…'" + x + "'" or `…${x}` into ("… ?", [x]). Returns undefined whenever a bound parameter would change
 * the meaning of the query: a value embedded inside a larger quoted string (LIKE '%x%') or used as an identifier
 * (ORDER BY ${col}, FROM ${table}). Those cases are still reported, but need a manual change.
 */
function parameterise(arg: ts.Expression): { sql: string; params: string[] } | undefined {
  const parts: ({ lit: string } | { expr: string })[] = [];
  if (ts.isTemplateExpression(arg)) {
    parts.push({ lit: arg.head.text });
    for (const sp of arg.templateSpans) { parts.push({ expr: sp.expression.getText() }); parts.push({ lit: sp.literal.text }); }
  } else {
    for (const o of flattenConcat(arg)) parts.push(isTextLit(o) ? { lit: o.text } : { expr: o.getText() });
  }
  // merge neighbouring literals so quote checks see the whole text
  const merged: typeof parts = [];
  for (const p of parts) { const last = merged[merged.length - 1]; if ("lit" in p && last && "lit" in last) last.lit += p.lit; else merged.push({ ...p }); }
  const params: string[] = [];
  let sql = "";
  for (let i = 0; i < merged.length; i++) {
    const p = merged[i];
    if ("lit" in p) { sql += p.lit; continue; }
    const prev = sql, next = (merged[i + 1] as { lit?: string } | undefined)?.lit ?? "";
    const q = /['"`]$/.test(prev) && next[0] === prev.slice(-1) ? prev.slice(-1) : "";
    if (q) { sql = prev.slice(0, -1) + "?"; (merged[i + 1] as { lit: string }).lit = next.slice(1); params.push(p.expr); continue; }
    const open = (prev.match(/'/g) ?? []).length % 2 === 1 || (prev.match(/"/g) ?? []).length % 2 === 1;
    const ident = /\b(from|join|into|update|table|(order|group)\s+by)\s*$/i.test(prev) || /\b(order|group)\s+by\b[^?]*,\s*$/i.test(prev);
    if (open || ident) return undefined;
    sql += "?"; params.push(p.expr);
  }
  return { sql, params };
}

type Rule = (ctx: Ctx, node: ts.Node, out: Raw[]) => void;

const sqlInjection: Rule = (ctx, n, out) => {
  if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression) || !SQL_CALLS.has(n.expression.name.text)) return;
  const arg = n.arguments[0];
  if (!arg) return;
  const dynamic = (ts.isTemplateExpression(arg)) || (ts.isBinaryExpression(arg) && flattenConcat(arg).some((o) => !isTextLit(o)) && flattenConcat(arg).some(isTextLit));
  if (!dynamic) return;
  const literalText = ts.isTemplateExpression(arg) ? arg.head.text + arg.templateSpans.map((s) => s.literal.text).join(" ") : flattenConcat(arg).filter(isTextLit).map((l) => l.text).join(" ");
  if (!SQL_WORDS.test(literalText)) return;
  const fixed = n.arguments.length === 1 ? parameterise(arg) : undefined;
  out.push(mk(ctx, n, {
    rule: "sql-injection", title: "SQL injection via string concatenation", severity: "critical", category: "security", agent: "security",
    message: "User-controlled values are concatenated into the SQL text, so a crafted value can change the query.",
    why: "An attacker can send input such as ' OR '1'='1 to read, change or delete rows they should never reach. Bound parameters keep data and SQL separate.",
    refs: [{ label: "OWASP A03: Injection", url: "https://owasp.org/Top10/A03_2021-Injection/" }, { label: "CWE-89", url: "https://cwe.mitre.org/data/definitions/89.html" }],
    fix: fixed ? makeFix(ctx, [{ start: arg.getStart(ctx.sf), end: arg.getEnd(), text: `${JSON.stringify(fixed.sql)}, [${fixed.params.join(", ")}]` }]) : undefined,
    testName: "binds user input as a query parameter",
  }));
};

const PASSWORD_KEY = /^(password|passwd|pwd|passwordhash)$/i;
const HASH_WORDS = /\b(bcrypt|argon2|scrypt|pbkdf2|hashPassword|hash)\b/;

const plaintextPassword: Rule = (ctx, n, out) => {
  if (!ts.isPropertyAssignment(n) || !PASSWORD_KEY.test(n.name.getText()) || !ts.isObjectLiteralExpression(n.parent)) return;
  const init = n.initializer;
  if (ts.isCallExpression(init) || ts.isAwaitExpression(init) || isTextLit(init)) return;
  if (HASH_WORDS.test(ctx.text)) return;
  const fn = enclosingFn(n);
  const edits: Edit[] = [{ start: init.getStart(ctx.sf), end: init.getEnd(), text: `await bcrypt.hash(${init.getText()}, 12)` }];
  const cjs = /\brequire\(/.test(ctx.text);
  let at = 0;
  for (const st of ctx.sf.statements) if (ts.isVariableStatement(st) && /require\(/.test(st.getText())) at = st.getEnd();
  edits.push({ start: at, end: at, text: (at ? "\n" : "") + (cjs ? 'const bcrypt = require("bcrypt");' : 'import bcrypt from "bcrypt";') + (at ? "" : "\n") });
  out.push(mk(ctx, n, {
    rule: "plaintext-password", title: "Password stored in plain text", severity: "critical", category: "security", agent: "security",
    message: "The password is written to the database exactly as received. No hashing function is used in this file.",
    why: "If the database leaks, every account is exposed, and users who reuse passwords are exposed elsewhere too. Passwords must be stored as salted, slow hashes.",
    refs: [{ label: "OWASP A02: Cryptographic Failures", url: "https://owasp.org/Top10/A02_2021-Cryptographic_Failures/" }, { label: "CWE-256", url: "https://cwe.mitre.org/data/definitions/256.html" }],
    fix: fn && isAsync(fn) ? makeFix(ctx, edits) : makeFix(ctx, edits, false),
    testName: "stores a hash, never the raw password",
  }));
};

const CREATE_NAME = /^(create|register|signup|signUp|add|update|save)[A-Z_]?/;
const OPTIONAL_FIELD = /^(role|createdAt|updatedAt|id)$/;

const missingValidation: Rule = (ctx, n, out) => {
  if (!isFn(n) || !n.body || !ts.isBlock(n.body) || n.parameters.length === 0) return;
  const name = fnName(n);
  if (!CREATE_NAME.test(name)) return;
  const p0 = n.parameters[0].name;
  if (!ts.isIdentifier(p0)) return;
  const param = p0.text;
  let validated = false;
  const fields = new Set<string>();
  const walk = (x: ts.Node) => {
    if (ts.isIfStatement(x) && x.expression.getText().includes(param)) validated = true;
    if (ts.isCallExpression(x) && /valid|schema|parse|assert|check|sanitize/i.test(x.expression.getText())) validated = true;
    if (ts.isPropertyAccessExpression(x) && ts.isIdentifier(x.expression) && x.expression.text === param) fields.add(x.name.text);
    ts.forEachChild(x, walk);
  };
  walk(n.body);
  if (validated || fields.size === 0) return;
  const required = [...fields].filter((f) => !OPTIONAL_FIELD.test(f));
  const guard = required.length ? `\n  if (!${param}${required.map((f) => ` || typeof ${param}.${f} !== "string" || ${param}.${f}.trim() === ""`).join("")}) {\n    throw new TypeError("${name}: invalid input");\n  }` : "";
  const at = n.body.getStart(ctx.sf) + 1;
  out.push(mk(ctx, n.name ?? n, {
    rule: "missing-validation", title: "No input validation before writing data", severity: "high", category: "security", agent: "backend",
    message: `${name}() uses fields of "${param}" (${[...fields].join(", ")}) without checking they exist or have the right type.`,
    why: "Missing or malformed fields reach the database, produce confusing errors, and open the door to injection and data-corruption bugs.",
    refs: [{ label: "OWASP A04: Insecure Design", url: "https://owasp.org/Top10/A04_2021-Insecure_Design/" }, { label: "CWE-20", url: "https://cwe.mitre.org/data/definitions/20.html" }],
    fix: guard ? makeFix(ctx, [{ start: at, end: at, text: guard }]) : undefined,
    testName: "rejects missing or malformed fields",
  }));
};

const PRIVILEGED = new Set(["admin", "root", "superuser", "owner", "superadmin"]);

const unsafeDefaultRole: Rule = (ctx, n, out) => {
  let lit: ts.StringLiteral | undefined;
  if (ts.isBinaryExpression(n) && (n.operatorToken.kind === ts.SyntaxKind.BarBarToken || n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) && ts.isStringLiteral(n.right) && /role|permission|level/i.test(n.left.getText())) lit = n.right;
  if (!lit || !PRIVILEGED.has(lit.text.toLowerCase())) return;
  out.push(mk(ctx, n, {
    rule: "unsafe-default-role", title: "Privileged role used as the default", severity: "high", category: "security", agent: "security",
    message: `New accounts without an explicit role become "${lit.text}".`,
    why: "Anyone who omits the field (or an attacker who removes it) is granted full privileges. Defaults must be the least-privileged role.",
    refs: [{ label: "OWASP A01: Broken Access Control", url: "https://owasp.org/Top10/A01_2021-Broken_Access_Control/" }, { label: "CWE-1188", url: "https://cwe.mitre.org/data/definitions/1188.html" }],
    fix: makeFix(ctx, [{ start: lit.getStart(ctx.sf), end: lit.getEnd(), text: '"user"' }]),
    testName: "defaults to the least-privileged role",
  }));
};

const unhandledPromise: Rule = (ctx, n, out) => {
  if (!ts.isExpressionStatement(n) || !ts.isCallExpression(n.expression)) return;
  const callee = n.expression.expression;
  const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
  const looksAsync = ctx.asyncNames.has(name) || (ts.isIdentifier(callee) && /^(fetch)$/.test(name));
  if (!looksAsync) return;
  const fn = enclosingFn(n);
  const canAwait = !!fn && isAsync(fn);
  out.push(mk(ctx, n, {
    rule: "unhandled-promise", title: "Promise is neither awaited nor handled", severity: "medium", category: "quality", agent: "backend",
    message: `${name}() returns a promise that is ignored. If it rejects, Node reports an unhandled rejection and the caller never learns.`,
    why: "Since Node 15 an unhandled rejection terminates the process by default. Even when it does not, failures vanish silently and work finishes in an unpredictable order.",
    refs: [{ label: "Node.js: unhandled rejections", url: "https://nodejs.org/api/cli.html#--unhandled-rejectionsmode" }],
    fix: canAwait ? makeFix(ctx, [{ start: n.getStart(ctx.sf), end: n.getStart(ctx.sf), text: "await " }]) : undefined,
    testName: "waits for and surfaces the async call",
  }));
};

const noPagination: Rule = (ctx, n, out) => {
  if (!(isTextLit(n) || ts.isTemplateExpression(n))) return;
  if (ts.isBinaryExpression(n.parent) || ts.isTemplateSpan(n.parent)) return;
  const t = ts.isTemplateExpression(n) ? n.head.text : n.text;
  if (!/^\s*select\b/i.test(t) || /\b(where|limit|count\s*\()/i.test(ts.isTemplateExpression(n) ? n.getText() : t)) return;
  out.push(mk(ctx, n, {
    rule: "no-pagination", title: "Unbounded list query (no LIMIT)", severity: "medium", category: "performance", agent: "perf",
    message: "The query returns every row of the table. Response time and memory grow with the data.",
    why: "It works with 50 rows in development and falls over with 500,000 in production. Pagination keeps latency and memory flat.",
    refs: [{ label: "Use The Index, Luke: pagination", url: "https://use-the-index-luke.com/sql/partial-results" }],
    fix: makeFix(ctx, [{ start: n.getEnd() - 1, end: n.getEnd() - 1, text: " LIMIT 100" }]),
    testName: "limits the number of rows returned",
  }));
};

const LOOPS = new Set([ts.SyntaxKind.ForStatement, ts.SyntaxKind.ForOfStatement, ts.SyntaxKind.ForInStatement, ts.SyntaxKind.WhileStatement, ts.SyntaxKind.DoStatement]);
const DATA_CALL = /(query|execute|find\w*|get\w*|fetch\w*|select|load\w*|read\w*)$/i;

const nPlusOne: Rule = (ctx, n, out) => {
  if (!ts.isAwaitExpression(n) || !ts.isCallExpression(n.expression)) return;
  const c = n.expression.expression;
  const name = ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) ? c.name.text : "";
  if (!DATA_CALL.test(name)) return;
  for (let p: ts.Node | undefined = n.parent; p && !isFn(p); p = p.parent) {
    if (LOOPS.has(p.kind)) {
      out.push(mk(ctx, n, {
        rule: "n-plus-one", title: "Query inside a loop (N+1)", severity: "medium", category: "performance", agent: "perf",
        message: `${name}() is awaited once per iteration, so ${"N"} items cost N+1 round trips to the database.`,
        why: "Latency grows linearly with the list and every round trip holds a pooled connection. One batched query (WHERE id IN (…) with GROUP BY) does the same work in a single trip.",
        refs: [{ label: "N+1 query problem", url: "https://stackoverflow.com/q/97197" }],
        fix: undefined,
        testName: "issues a single batched query",
      }));
      return;
    }
  }
};

const SECRET_KEY = /(secret|api[_-]?key|private[_-]?key|passwd|password|access[_-]?token|auth[_-]?token)/i;
const toEnv = (k: string) => k.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^A-Za-z0-9]+/g, "_").toUpperCase();

const hardcodedSecret: Rule = (ctx, n, out) => {
  if (!(ts.isPropertyAssignment(n) || ts.isVariableDeclaration(n))) return;
  const init = ts.isPropertyAssignment(n) ? n.initializer : n.initializer;
  if (!init || !isTextLit(init) || init.text.length < 8) return;
  const key = n.name.getText();
  if (!SECRET_KEY.test(key)) return;
  out.push(mk(ctx, n, {
    rule: "hardcoded-secret", title: "Secret committed in source code", severity: "critical", category: "security", agent: "security",
    message: `"${key}" holds a literal credential. Anyone with read access to the repository can use it.`,
    why: "Secrets in git history stay there even after deletion. Anyone who ever cloned the repo can sign tokens or call the API as you. Load secrets from the environment and rotate this one.",
    refs: [{ label: "OWASP A07: Identification and Authentication Failures", url: "https://owasp.org/Top10/A07_2021-Identification_and_Authentication_Failures/" }, { label: "CWE-798", url: "https://cwe.mitre.org/data/definitions/798.html" }],
    fix: makeFix(ctx, [{ start: init.getStart(ctx.sf), end: init.getEnd(), text: `process.env.${toEnv(key)}` }]),
    testName: "reads the secret from the environment",
  }));
};

const emptyCatch: Rule = (ctx, n, out) => {
  if (!ts.isCatchClause(n) || n.block.statements.length > 0) return;
  if (/\S/.test(ctx.text.slice(n.block.getStart(ctx.sf) + 1, n.block.getEnd() - 1))) return; // has a comment
  const v = n.variableDeclaration?.name.getText();
  out.push(mk(ctx, n, {
    rule: "empty-catch", title: "Error swallowed by an empty catch block", severity: "medium", category: "quality", agent: "backend",
    message: "The failure is caught and discarded, so callers continue as if the operation worked.",
    why: "Swallowed errors turn outages into silent data problems that are only found weeks later.",
    refs: [{ label: "ESLint no-empty", url: "https://eslint.org/docs/latest/rules/no-empty" }],
    fix: v ? makeFix(ctx, [{ start: n.block.getStart(ctx.sf) + 1, end: n.block.getStart(ctx.sf) + 1, text: ` console.error(${v});` }]) : undefined,
    testName: "reports the failure instead of ignoring it",
  }));
};

const looseEquality: Rule = (ctx, n, out) => {
  if (!ts.isBinaryExpression(n)) return;
  const k = n.operatorToken.kind;
  if (k !== ts.SyntaxKind.EqualsEqualsToken && k !== ts.SyntaxKind.ExclamationEqualsToken) return;
  if (n.left.kind === ts.SyntaxKind.NullKeyword || n.right.kind === ts.SyntaxKind.NullKeyword) return;
  const strict = k === ts.SyntaxKind.EqualsEqualsToken ? "===" : "!==";
  out.push(mk(ctx, n, {
    rule: "loose-equality", title: "Loose equality (== / !=)", severity: "low", category: "quality", agent: "backend",
    message: `"${n.operatorToken.getText()}" coerces types before comparing, so "1" == 1 is true and ids of different types compare equal.`,
    why: "Authorisation checks such as owner comparisons should never depend on implicit coercion.",
    refs: [{ label: "ESLint eqeqeq", url: "https://eslint.org/docs/latest/rules/eqeqeq" }],
    fix: makeFix(ctx, [{ start: n.operatorToken.getStart(ctx.sf), end: n.operatorToken.getEnd(), text: strict }]),
    testName: "compares ids strictly",
  }));
};

const dynamicCode: Rule = (ctx, n, out) => {
  const isEval = ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "eval";
  const isNewFn = ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "Function";
  if (!isEval && !isNewFn) return;
  out.push(mk(ctx, n, {
    rule: "dynamic-code", title: "Dynamic code execution (eval / new Function)", severity: "critical", category: "security", agent: "security",
    message: "Strings are compiled and executed as code.",
    why: "If any part of the string is influenced by a user, they can run arbitrary code with the server's privileges.",
    refs: [{ label: "CWE-95", url: "https://cwe.mitre.org/data/definitions/95.html" }],
    testName: "never evaluates user-supplied strings",
  }));
};

const domXss: Rule = (ctx, n, out) => {
  if (!ts.isBinaryExpression(n) || n.operatorToken.kind !== ts.SyntaxKind.EqualsToken || !ts.isPropertyAccessExpression(n.left)) return;
  if (!/^(innerHTML|outerHTML)$/.test(n.left.name.text) || isTextLit(n.right)) return;
  out.push(mk(ctx, n, {
    rule: "dom-xss", title: "Untrusted value written with innerHTML", severity: "high", category: "security", agent: "frontend",
    message: `${n.left.name.text} receives a non-constant value, which the browser parses as HTML.`,
    why: "A value containing <img onerror=…> runs script in the visitor's session (cross-site scripting). Use textContent, or sanitise first.",
    refs: [{ label: "OWASP: XSS", url: "https://owasp.org/www-community/attacks/xss/" }, { label: "CWE-79", url: "https://cwe.mitre.org/data/definitions/79.html" }],
    fix: makeFix(ctx, [{ start: n.left.name.getStart(ctx.sf), end: n.left.name.getEnd(), text: "textContent" }], false),
    testName: "escapes markup in user content",
  }));
};

const jsxXss: Rule = (ctx, n, out) => {
  if (!ts.isJsxAttribute(n) || n.name.getText() !== "dangerouslySetInnerHTML") return;
  const v = n.initializer;
  if (v && ts.isJsxExpression(v) && v.expression && ts.isObjectLiteralExpression(v.expression)) {
    const html = v.expression.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText() === "__html") as ts.PropertyAssignment | undefined;
    if (html && isTextLit(html.initializer)) return;
  }
  out.push(mk(ctx, n, {
    rule: "dom-xss", title: "Untrusted value rendered with dangerouslySetInnerHTML", severity: "high", category: "security", agent: "frontend",
    message: "React inserts this value as raw HTML without escaping.",
    why: "A value containing <img onerror=…> runs script in the visitor's session (cross-site scripting). Render text normally, or sanitise the HTML first.",
    refs: [{ label: "React docs: dangerouslySetInnerHTML", url: "https://react.dev/reference/react-dom/components/common#dangerously-setting-the-inner-html" }, { label: "CWE-79", url: "https://cwe.mitre.org/data/definitions/79.html" }],
    testName: "escapes markup in user content",
  }));
};

export const RULES: Rule[] = [jsxXss, sqlInjection, plaintextPassword, missingValidation, unsafeDefaultRole, unhandledPromise, noPagination, nPlusOne, hardcodedSecret, emptyCatch, looseEquality, dynamicCode, domXss];

export function complexity(fn: ts.Node): number {
  let c = 1;
  const walk = (n: ts.Node) => {
    switch (n.kind) {
      case ts.SyntaxKind.IfStatement: case ts.SyntaxKind.ForStatement: case ts.SyntaxKind.ForInStatement: case ts.SyntaxKind.ForOfStatement:
      case ts.SyntaxKind.WhileStatement: case ts.SyntaxKind.DoStatement: case ts.SyntaxKind.CaseClause: case ts.SyntaxKind.CatchClause: case ts.SyntaxKind.ConditionalExpression:
        c++; break;
      case ts.SyntaxKind.BinaryExpression: {
        const k = (n as ts.BinaryExpression).operatorToken.kind;
        if (k === ts.SyntaxKind.AmpersandAmpersandToken || k === ts.SyntaxKind.BarBarToken || k === ts.SyntaxKind.QuestionQuestionToken) c++;
      }
    }
    if (n !== fn && isFn(n)) return; // nested functions are counted on their own
    ts.forEachChild(n, walk);
  };
  ts.forEachChild(fn, walk);
  return c;
}

export function collectFunctions(ctx: Ctx): FnInfo[] {
  const list: FnInfo[] = [];
  const visit = (n: ts.Node) => {
    if (isFn(n) && !ts.isConstructorDeclaration(n)) {
      const name = fnName(n);
      if (name !== "(anonymous)") list.push({ file: ctx.file, name, line: lineOf(ctx, n.getStart(ctx.sf)), endLine: lineOf(ctx, n.getEnd()), complexity: `CC ${complexity(n)}`, async: isAsync(n), exported: ctx.exported.has(name) });
    }
    ts.forEachChild(n, visit);
  };
  visit(ctx.sf);
  return list;
}

export function highComplexity(ctx: Ctx, fns: FnInfo[], out: Raw[]): void {
  for (const f of fns) {
    const cc = Number(f.complexity.slice(3));
    if (cc <= 10) continue;
    out.push({ rule: "high-complexity", title: `Function is hard to test (${f.complexity})`, severity: "medium", category: "quality", agent: "arch", file: ctx.file, line: f.line, lines: [f.line], endLine: f.endLine, fn: f.name,
      message: `${f.name}() has a cyclomatic complexity of ${cc} (guideline: 10 or less).`, why: "Each branch is another path to test. Split the function so each piece does one thing.", refs: [{ label: "Cyclomatic complexity", url: "https://en.wikipedia.org/wiki/Cyclomatic_complexity" }] });
  }
}
