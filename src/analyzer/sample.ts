/** Loads the bundled KaariKala sample project (dummy data used by the demo, tests and docs). */
import { fileURLToPath } from "node:url";
import { readProject } from "./fs.js";
import type { SourceFile } from "./types.js";

export const SAMPLE_ROOT = fileURLToPath(new URL("../../../samples/kaarikala-api/", import.meta.url));

export const loadSample = (root = SAMPLE_ROOT): SourceFile[] => readProject(root);

export const SAMPLE_META = {
  name: "KaariKala API", projectType: "Node.js REST API", profile: "Full review", stack: ["Node.js", "Express", "MySQL"], priority: "Security first",
  brief: "Marketplace backend for artisans and buyers. User accounts, orders and notifications. Review before launch.",
};

/** Seeded history shown on the dashboard. Clearly labelled as sample data in the UI. */
export const DEMO_HISTORY = [
  { name: "checkout-service", score: 88, findings: 6, when: "2 days ago" },
  { name: "kaarikala-api", score: 31, findings: 8, when: "today" },
  { name: "inventory-sync", score: 74, findings: 12, when: "5 days ago" },
  { name: "admin-dashboard", score: 81, findings: 9, when: "1 week ago" },
  { name: "mobile-gateway", score: 92, findings: 3, when: "2 weeks ago" },
];
export const DEMO_TREND = [62, 66, 64, 71, 74, 78, 83];
