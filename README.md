# CodeReview AI

[![CI](https://github.com/deepak-sasankan/code-review-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/deepak-sasankan/code-review-ai/actions/workflows/ci.yml)

Code review for JavaScript and TypeScript that points at the exact line, explains why it matters in plain English, applies the fix with one click and generates a test that proves it. It runs as a six-step web workspace, a command-line tool for CI, and a GitHub pull-request bot.

![Review screen](docs/screenshots/5-review.png)

## What it does

1. **Setup**: name, brief, project type, review profile (Full, Security, Performance) and tech stack.
2. **Upload**: bundled sample, your own files, or a GitHub repository.
3. **AI Analysis**: eight reviewers (intake, frontend, backend, security, performance, architecture, tests, report) report with a live log.
4. **Code Review**: annotated source, severity filters, before/after diff, **Apply fix**, and a generated Jest test per finding.
5. **Report**: one review in three views: developer (diffs), QA (test cases and a release gate), client (plain language).
6. **Export**: Word, print-to-PDF HTML, Markdown, and a CSV for Jira or Linear.

## How it really works

Honest description, because "AI" is easy to over-claim:

- The analysis is **deterministic static analysis**. It parses code with the TypeScript compiler's AST (which also parses JavaScript), so a rule never fires on text inside a string or comment. Twelve rules are listed in [docs/API.md](docs/API.md#rules).
- The "eight reviewers" are rule groups that report under an agent name. **No language model is called**, and your code is never sent anywhere. The result is the same every time you run it.
- Fixes are offset-based edits to the original text, so formatting is preserved. After applying fixes the review re-runs; fixes are idempotent.
- Generated tests are templates filled from the finding (function name, file, mocked module path). They are checked to be syntactically valid JavaScript, but **they have not been executed against your code**. Treat them as a starting point.
- The analysis takes milliseconds. The animated "AI Analysis" screen replays its log at a readable pace and says so.
- Dashboard totals and the quality trend are **sample data**, labelled as such in the UI.

## Run it

```bash
npm install
npm test                # 25 tests
npm run build
npm start               # http://localhost:3000
```

Node 20 or newer. The runtime dependency is `typescript`; `esbuild` bundles the browser app.

### Command line (for CI)

```bash
node dist/src/cli.js ./my-project --view qa
node dist/src/cli.js ./my-project --format json
node dist/src/cli.js ./my-project --fail-under 75   # exit code 1 when the score is lower
```

### GitHub pull-request bot

```bash
GITHUB_TOKEN=...            # fine-grained token: Pull requests (write), Contents (read)
GITHUB_WEBHOOK_SECRET=...   # the secret you set on the webhook
npm start
```

Add a webhook to your repository: payload URL `https://your-host/api/github/webhook`, content type `application/json`, event **Pull requests**. On each opened, updated or reopened PR the bot reviews the changed code files and posts **one** review. Single-line fixes arrive as GitHub `suggestion` blocks you can accept in one click, and critical or high findings request changes. The signature is verified with HMAC-SHA256 before anything is read. The flow is covered by tests against a mocked GitHub API; it has not been run against live GitHub from this repository's CI.

Secrets are read from the environment only. Nothing is stored in the repository.

## Sample data

`samples/kaarikala-api` is a small marketplace API with realistic mistakes: SQL built from strings, a plain-text password, a committed JWT secret, a privileged default role, missing validation, ignored promises, an unbounded list query and a query inside a loop. The review finds nine issues (score 22/100); automatic fixes resolve eight and the score reaches 91. The one left (N+1) needs a design change and is reported as such.

## Scoring

Each finding subtracts from 100: critical 15, high 6, medium 4, low 2; minus 5 more when the project has no test files. Category scores (security, quality, performance, tests) use the same weights.

## Project layout

```
src/analyzer/   rules (AST), scoring, fixes, test generator, reports
src/github/     webhook verification, PR bot, repository import
src/server/     node:http API and static server
src/cli.ts      CI command
web/            browser app (vanilla TypeScript, bundled with esbuild)
samples/        KaariKala API sample project
test/           25 tests (analyzer, fixes, reports, server, webhook)
```

## Limits

- JavaScript and TypeScript only. Other languages are not parsed.
- Rules look at one file at a time, apart from a project-wide list of async function names. They cannot follow data across modules, so some real problems will be missed and some findings may be false positives. Review the diff before applying.
- The N+1, validation and password rules use naming heuristics (`query`, `create*`, `password`).

## License

MIT. Copyright (c) Deepak Sasankan.
