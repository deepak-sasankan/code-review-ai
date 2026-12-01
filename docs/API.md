# HTTP API

All endpoints are JSON unless noted. Limits: 4 MB request body, 300 files per review, 400 KB per file.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | `{ ok, github }` (`github` is true when a token is configured) |
| GET | `/api/sample` | The bundled KaariKala sample project (`meta`, `files`) |
| GET | `/api/dashboard` | Sample totals (labelled as such), your run count, recent reviews |
| GET | `/api/reviews` | Your reviews, newest first |
| POST | `/api/reviews` | Run a review. Body: `{ source: "sample" }`, `{ files: [{path, content}] }` or `{ source: "github", repo: "owner/repo" }`, plus optional `name, brief, projectType, profile, stack, priority` |
| GET | `/api/reviews/:id` | A stored review (findings, functions, generated tests, log) |
| POST | `/api/reviews/:id/fix` | `{ ids: ["BUG-02"] }` or `{ all: true }`. Applies automatic fixes, re-runs the review, returns `{ review, applied, skipped, scoreBefore, scoreAfter }` |
| GET | `/api/reviews/:id/export?view=developer\|qa\|client&format=md\|html\|doc\|csv` | Report downloads. `csv` is the Jira / Linear issue import |
| GET | `/api/reviews/:id/tests` | Generated Jest test files |
| POST | `/api/github/webhook` | GitHub `pull_request` webhook. Needs `GITHUB_TOKEN` and `GITHUB_WEBHOOK_SECRET`. Signature checked with HMAC-SHA256 |

Errors are `{ "error": "message" }` with 400 (bad input), 401 (bad webhook signature), 404, 413, 501 (feature not configured).

## Rules

| Rule | Severity | Category | Automatic fix |
|---|---|---|---|
| `sql-injection` | critical | security | bound parameters |
| `hardcoded-secret` | critical | security | `process.env.NAME` |
| `plaintext-password` | critical | security | `bcrypt.hash(…, 12)` plus import |
| `dynamic-code` (`eval`, `new Function`) | critical | security | none |
| `missing-validation` | high | security | type and presence guard |
| `unsafe-default-role` | high | security | `"user"` |
| `dom-xss` (`innerHTML`) | high | security | `textContent` (manual) |
| `unhandled-promise` | medium | quality | `await` |
| `empty-catch` | medium | quality | log the error |
| `high-complexity` (CC > 10) | medium | quality | none |
| `no-pagination` | medium | performance | `LIMIT 100` |
| `n-plus-one` | medium | performance | none |
| `loose-equality` | low | quality | `===` |
