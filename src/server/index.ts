import { createApp } from "./app.js";

const port = Number(process.env.PORT ?? 3000);
const app = createApp({ dataDir: process.env.DATA_DIR ?? "data", githubToken: process.env.GITHUB_TOKEN, webhookSecret: process.env.GITHUB_WEBHOOK_SECRET });
app.listen(port, process.env.HOST ?? "127.0.0.1", () => {
  console.log(`CodeReview AI on http://localhost:${port}  (GitHub bot ${process.env.GITHUB_TOKEN && process.env.GITHUB_WEBHOOK_SECRET ? "enabled" : "off: set GITHUB_TOKEN and GITHUB_WEBHOOK_SECRET"})`);
});
