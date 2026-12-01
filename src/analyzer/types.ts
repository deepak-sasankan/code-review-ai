/** Shared types for the analyzer, server and browser app. */
export type Severity = "critical" | "high" | "medium" | "low";
export type Category = "security" | "quality" | "performance" | "tests";
export type AgentId = "intake" | "frontend" | "backend" | "security" | "perf" | "arch" | "tests" | "srs";

/** Offset-based text edit applied to the original file content. */
export interface Edit { start: number; end: number; text: string; }
export interface Fix { before: string; after: string; edits: Edit[]; autoApply: boolean; }

export interface Finding {
  id: string;            // BUG-01 …
  rule: string;
  title: string;
  severity: Severity;
  category: Category;
  agent: AgentId;
  file: string;
  line: number;
  lines: number[];       // every line the finding applies to (grouped rules list several)
  endLine?: number;
  fn?: string;           // enclosing function name, when known
  message: string;
  why: string;           // plain-English reason it matters
  refs: { label: string; url?: string }[];
  fix?: Fix;
  testName?: string;
}

export interface FnInfo { file: string; name: string; line: number; endLine: number; complexity: string; async: boolean; exported: boolean; }
export interface SourceFile { path: string; content: string; }
export interface GeneratedTest { finding?: string; kind: "unit" | "security" | "perf"; name: string; code: string; }

export interface FileResult { file: string; findings: Omit<Finding, "id">[]; functions: FnInfo[]; lines: number; }

export interface Review {
  id: string; name: string; brief: string; projectType: string; profile: string; stack: string[]; priority: string;
  source: { kind: "sample" | "files" | "github"; label: string; branch?: string };
  createdAt: string; files: SourceFile[]; findings: Finding[]; functions: FnInfo[]; tests: GeneratedTest[];
  hasTestFiles: boolean; score: number; categories: Record<Category, number>; counts: Record<Severity, number>;
  log: LogLine[]; agents: AgentSummary[]; confidence: number;
}
export interface LogLine { at: string; agent: AgentId | "pipeline"; text: string; }
export interface AgentSummary { id: AgentId; name: string; result: string; }

export const SEVERITY_WEIGHT: Record<Severity, number> = { critical: 15, high: 6, medium: 4, low: 2 };
export const SEVERITIES: Severity[] = ["critical", "high", "medium", "low"];
