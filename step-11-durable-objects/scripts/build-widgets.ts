/**
 * npm run build:widgets    Turns each widgets/<name>/index.tsx into dist/widgets/<name>.html
 *
 * Each file holds its own JavaScript and CSS, because the host shows a widget in a locked
 * frame that may not load anything from the internet. The server hands these files out as
 * ui:// resources (src/widgets.ts). They are build output, so git ignores them.
 */
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import react from "@vitejs/plugin-react";
import { build, type Rollup } from "vite";

const ROOT = join(import.meta.dirname, "..");
const OUT = join(ROOT, "dist/widgets");
const LARGEST = 1_000_000; // Characters. A widget is sent on every first use, so notice when one grows.

const names = (await readdir(join(ROOT, "widgets"), { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
await rm(OUT, { recursive: true, force: true }); // Or a deleted widget would stay behind.
await mkdir(OUT, { recursive: true });

for (const name of names) {
  const { output } = (await build({
    root: ROOT,
    configFile: false, // vite.config.ts builds the Worker, not these.
    logLevel: "warn",
    plugins: [react()],
    build: {
      write: false,
      modulePreload: false,
      // Without this, Vite rewrites light-dark() for older browsers, and that version ignores the host's theme.
      cssTarget: ["chrome123", "firefox120", "safari17.5"],
      assetsInlineLimit: Number.MAX_SAFE_INTEGER, // Images and fonts go inside too.
      rollupOptions: { input: join(ROOT, "widgets", name, "index.tsx"), output: { format: "iife" } },
    },
  })) as Rollup.RollupOutput;

  let [script, style] = ["", ""];
  for (const file of output) {
    if (file.type === "chunk") script += file.code;
    else if (file.fileName.endsWith(".css")) style += file.source;
    else throw new Error(`${name} needs ${file.fileName} as a separate file, and a widget can't load one`);
  }
  // Inside a page, these two texts would end or confuse the script, even within a string.
  script = script.replaceAll("</script", "<\\/script").replaceAll("<!--", "<\\!--");
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>${name}</title>
<style>${style}</style>
</head>
<body>
<div id="root"></div>
<script>${script}</script>
</body>
</html>
`;
  if (html.length > LARGEST) throw new Error(`${name} is ${html.length} characters, over the limit of ${LARGEST}`);
  await writeFile(join(OUT, `${name}.html`), html);
  console.log(`${name}.html: ${Math.round(html.length / 1000)} kB`);
}
