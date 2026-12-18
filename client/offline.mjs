import { build } from "vite";
import { writeFile } from "node:fs/promises";
const result = await build({
  configFile: false,
  publicDir: false,
  logLevel: "error",
  esbuild: { jsx: "automatic" },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    lib: { entry: "src/offline.tsx", formats: ["iife"], name: "LunchRush" },
    write: false,
    cssCodeSplit: false,
  },
});
const output = (Array.isArray(result) ? result[0] : result).output;
const js = output.find((f) => f.type === "chunk").code,
  css = output.find((f) => f.fileName.endsWith(".css")).source;
await writeFile(
  "../QLess-Demo.html",
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>QLess · Lunch rush lab</title><style>${css}</style></head><body><div id="root"></div><script>${js.replaceAll(/<\/script/gi, "<\\/script")}</script></body></html>`,
);
