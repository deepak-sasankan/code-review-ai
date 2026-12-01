/** Generates Jest test files from findings. Templates are deterministic; nothing is sent to a model. */
import { posix } from "node:path";
import type { Finding, GeneratedTest, SourceFile } from "./types.js";

const noExt = (p: string) => p.replace(/\.(c|m)?(j|t)sx?$/, "");
const rel = (from: string, to: string) => { const r = posix.relative("test", to); return r.startsWith(".") ? r : "./" + r; void from; };

function modulePath(file: string): string { return rel("test", noExt(file)); }

/** Finds the first local require/import path in `file` whose text matches `re`, resolved from the project root. */
function localDep(files: SourceFile[], file: string, re: RegExp): string | undefined {
  const src = files.find((f) => f.path === file)?.content ?? "";
  const m = src.match(new RegExp(`require\\(["'](\\.{1,2}/[^"']*${re.source}[^"']*)["']\\)|from ["'](\\.{1,2}/[^"']*${re.source}[^"']*)["']`, "i"));
  const target = m?.[1] ?? m?.[2];
  return target ? posix.normalize(posix.join(posix.dirname(file), target)) : undefined;
}

export function generateTests(findings: Finding[], files: SourceFile[]): GeneratedTest[] {
  const out: GeneratedTest[] = [];
  for (const f of findings) {
    const fn = f.fn ?? "targetFunction";
    const mod = modulePath(f.file);
    const db = localDep(files, f.file, /db/);
    const dbPath = db ? modulePath(db) : "../src/config/db";
    const header = (extra = "") => `const { ${fn} } = require("${mod}");\n${extra}`;
    let code = "";
    switch (f.rule) {
      case "sql-injection":
        code = `jest.mock("${dbPath}");\nconst db = require("${dbPath}");\n${header()}\ndescribe("${fn}: SQL injection", () => {\n  it("${f.testName}", async () => {\n    db.query.mockResolvedValue([]);\n    const payload = "' OR '1'='1";\n    await ${fn}(payload);\n    const [sql, params] = db.query.mock.calls[0];\n    expect(sql).not.toContain(payload);\n    expect(params).toContain(payload);\n  });\n});\n`;
        break;
      case "plaintext-password":
        code = `jest.mock("${dbPath}");\nconst db = require("${dbPath}");\n${header()}\ndescribe("${fn}: password storage", () => {\n  it("${f.testName}", async () => {\n    db.query.mockResolvedValue({ insertId: 1 });\n    await ${fn}({ name: "Asha", email: "asha@example.com", password: "S3cret!pass" });\n    const stored = JSON.stringify(db.query.mock.calls[0]);\n    expect(stored).not.toContain("S3cret!pass");\n  });\n});\n`;
        break;
      case "missing-validation":
        code = `jest.mock("${dbPath}");\nconst db = require("${dbPath}");\n${header()}\ndescribe("${fn}: input validation", () => {\n  it.each([undefined, null, {}, { name: 5, email: "x", password: "y" }])("${f.testName} (%p)", async (bad) => {\n    await expect(${fn}(bad)).rejects.toThrow();\n    expect(db.query).not.toHaveBeenCalled();\n  });\n});\n`;
        break;
      case "unsafe-default-role":
        code = `jest.mock("${dbPath}");\nconst db = require("${dbPath}");\njest.mock("${modulePath(localDep(files, f.file, /notify/) ?? "src/utils/notify")}");\n${header()}\ndescribe("${fn}: default role", () => {\n  it("${f.testName}", async () => {\n    db.query.mockResolvedValue({ insertId: 7 });\n    const user = await ${fn}({ name: "Asha", email: "asha@example.com", password: "S3cret!pass" });\n    expect(user.role).toBe("user");\n  });\n});\n`;
        break;
      case "unhandled-promise":
        code = `jest.mock("${dbPath}");\nconst db = require("${dbPath}");\nconst notify = require("${modulePath(localDep(files, f.file, /notify/) ?? "src/utils/notify")}");\njest.mock("${modulePath(localDep(files, f.file, /notify/) ?? "src/utils/notify")}");\n${header()}\ndescribe("${fn}: async side effects", () => {\n  it("${f.testName}", async () => {\n    db.query.mockResolvedValue({ insertId: 1 });\n    let finished = false;\n    for (const fn of Object.values(notify)) fn.mockImplementation(() => new Promise((r) => setTimeout(() => { finished = true; r(); }, 10)));\n    await ${fn}(${fn === "createUser" ? '{ name: "Asha", email: "asha@example.com", password: "S3cret!pass" }' : "1"});\n    expect(finished).toBe(true);\n  });\n});\n`;
        break;
      case "no-pagination":
        code = `jest.mock("${dbPath}");\nconst db = require("${dbPath}");\n${header()}\ndescribe("${fn}: pagination", () => {\n  it("${f.testName}", async () => {\n    db.query.mockResolvedValue([]);\n    await ${fn}();\n    expect(db.query.mock.calls[0][0]).toMatch(/\\bLIMIT\\b/i);\n  });\n});\n`;
        break;
      case "n-plus-one":
        code = `jest.mock("${dbPath}");\nconst db = require("${dbPath}");\n${header()}\ndescribe("${fn}: query count", () => {\n  it("${f.testName}", async () => {\n    db.query.mockResolvedValue([{ n: 1 }]);\n    await ${fn}([1, 2, 3, 4, 5]);\n    expect(db.query).toHaveBeenCalledTimes(1);\n  });\n});\n`;
        break;
      case "hardcoded-secret":
        code = `describe("secrets in ${f.file}", () => {\n  it("${f.testName}", () => {\n    process.env.JWT_SECRET = "from-environment";\n    jest.resetModules();\n    const cfg = require("${modulePath(f.file)}");\n    expect(Object.values(cfg)).toContain("from-environment");\n    expect(JSON.stringify(cfg)).not.toMatch(/super-secret/);\n  });\n});\n`;
        break;
      case "loose-equality":
        code = `${header()}describe("${fn}: strict comparison", () => {\n  it("${f.testName}", () => {\n    expect(${fn}({ id: "1" }, 1)).toBe(false);\n  });\n});\n`;
        break;
      default:
        code = `${header()}describe("${fn}", () => {\n  it.todo("${f.testName ?? "covers " + f.title.toLowerCase()}");\n});\n`;
    }
    out.push({ finding: f.id, kind: f.category === "performance" ? "perf" : f.category === "security" ? "security" : "unit", name: `${f.rule}.${f.fn ?? posix.basename(noExt(f.file))}.test.js`, code });
  }
  return out;
}
