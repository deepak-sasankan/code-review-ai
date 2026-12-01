/** Imports the code files of a GitHub repository (public, or private with a token) through the REST API. */
import { isCode } from "../analyzer/index.js";
import { MAX_FILES, MAX_FILE_BYTES } from "../analyzer/fs.js";
import type { SourceFile } from "../analyzer/types.js";
import type { Fetch } from "./bot.js";

export const REPO_RE = /^(?:https?:\/\/github\.com\/)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/;

export async function importRepo(spec: string, fetchImpl: Fetch, token?: string, ref?: string): Promise<{ files: SourceFile[]; label: string; branch: string }> {
  const m = REPO_RE.exec(spec.trim());
  if (!m) throw new Error("Use owner/repo or a github.com URL");
  const [, owner, repo] = m;
  const headers: Record<string, string> = { accept: "application/vnd.github+json", "user-agent": "codereview-ai", ...(token ? { authorization: `Bearer ${token}` } : {}) };
  const get = async (path: string) => { const r = await fetchImpl(`https://api.github.com${path}`, { headers }); if (!r.ok) throw new Error(`GitHub said ${r.status} for ${path}`); return r.json() as Promise<any>; };
  const branch = ref ?? (await get(`/repos/${owner}/${repo}`)).default_branch ?? "main";
  const tree = await get(`/repos/${owner}/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
  const picks = (tree.tree as { path: string; type: string; size?: number }[]).filter((t) => t.type === "blob" && isCode(t.path) && (t.size ?? 0) <= MAX_FILE_BYTES).slice(0, MAX_FILES);
  const files: SourceFile[] = [];
  for (const t of picks) {
    const blob = await get(`/repos/${owner}/${repo}/contents/${encodeURI(t.path)}?ref=${encodeURIComponent(branch)}`);
    if (blob.encoding === "base64") files.push({ path: t.path, content: Buffer.from(blob.content, "base64").toString("utf8") });
  }
  return { files, label: `${owner}/${repo}`, branch };
}
