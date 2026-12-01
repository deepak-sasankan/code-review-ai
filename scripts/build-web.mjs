import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";

mkdirSync("dist/web", { recursive: true });
await build({ entryPoints: ["web/app.ts"], bundle: true, format: "esm", target: "es2022", outfile: "dist/web/app.js", minify: true, sourcemap: false });
copyFileSync("web/index.html", "dist/web/index.html");
copyFileSync("web/style.css", "dist/web/style.css");
console.log("web built: dist/web");
