/** File-backed review store: one JSON file per review, written atomically. */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { Review } from "../analyzer/types.js";

export const ID_RE = /^[a-z0-9-]{6,48}$/;

export class Store {
  constructor(private dir: string) { mkdirSync(dir, { recursive: true }); }
  newId(name: string): string {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "review";
    return `${slug}-${randomBytes(3).toString("hex")}`;
  }
  private path(id: string) { if (!ID_RE.test(id)) throw new Error("invalid review id"); return join(this.dir, `${id}.json`); }
  get(id: string): Review | undefined { return ID_RE.test(id) && existsSync(this.path(id)) ? (JSON.parse(readFileSync(this.path(id), "utf8")) as Review) : undefined; }
  save(r: Review): void { const t = this.path(r.id); const tmp = `${t}.tmp-${process.pid}`; writeFileSync(tmp, JSON.stringify(r)); renameSync(tmp, t); }
  list(): { id: string; name: string; score: number; findings: number; createdAt: string }[] {
    return readdirSync(this.dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(this.dir, f), "utf8")) as Review)
      .map((r) => ({ id: r.id, name: r.name, score: r.score, findings: r.findings.length, createdAt: r.createdAt })).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}
