// Stamp one version into every link the app loads, so a browser never mixes files from two releases.
//   node scripts/stamp.mjs          rewrite the links (run before committing a change to css/, js/ or data/)
//   node scripts/stamp.mjs --check  exit 1 if the links are out of date (the tests run this)
//
// The version is a hash of css/, js/ and data/ with the stamps themselves left out, so it changes
// whenever any of them changes and stamping twice changes nothing. It goes into:
//   index.html  <meta name="app-version">, the stylesheet, boot.js and app.js links
//   js/*.js     every relative import ("./model.js?v=...") and worker URL (new URL("./fscworker.js?v=...", ...))
//   data/*      app.js reads the meta tag and adds ?v= to each data fetch
// GitHub Pages lets browsers cache files for about 10 minutes and ignores the query string, so new
// links mean new downloads; js/boot.js reloads once if a page still starts with mixed files.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const STAMP = /\?v=[0-9a-f]+/g;
// static imports, dynamic import("..."), and new URL("./worker.js", import.meta.url) for workers
const IMPORT = /(\bfrom\s*["']|\bimport\s*\(\s*["']|\bnew URL\(\s*["'])(\.\.?\/[^"'?]+\.js)(\?v=[0-9a-f]+)?(["'])/g;

function files(dir) {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]).sort();
}

export function version() {
  const h = createHash("sha256");
  for (const f of ["css", "js", "data"].flatMap(files)) {
    h.update(relative(ROOT, join(ROOT, f)).replaceAll("\\", "/"));
    h.update(readFileSync(join(ROOT, f), "utf8").replace(STAMP, "").replace(/\r\n/g, "\n"));
  }
  return h.digest("hex").slice(0, 10);
}

/** {path: new text} for every file whose links don't carry version v. */
export function stamped(v = version()) {
  const out = {};
  for (const f of files("js").filter((f) => f.endsWith(".js"))) {
    const text = readFileSync(join(ROOT, f), "utf8");
    const next = text.replace(IMPORT, (_, a, path, _old, b) => `${a}${path}?v=${v}${b}`);
    if (next !== text) out[f] = next;
  }
  const html = readFileSync(join(ROOT, "index.html"), "utf8");
  const nextHtml = html
    .replace(/<meta name="app-version" content="[^"]*">/, `<meta name="app-version" content="${v}">`)
    .replace(/(href|src)="((?:css|js)\/[^"?]+\.(?:css|js))(\?v=[0-9a-f]+)?"/g, (_, attr, path) => `${attr}="${path}?v=${v}"`);
  if (!nextHtml.includes(`<meta name="app-version" content="${v}">`)) throw new Error("index.html has no <meta name=\"app-version\">");
  if (nextHtml !== html) out["index.html"] = nextHtml;
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const v = version();
  const changes = stamped(v);
  if (process.argv.includes("--check")) {
    if (Object.keys(changes).length) {
      console.error(`links are out of date (version ${v}): ${Object.keys(changes).join(", ")}\nrun: node scripts/stamp.mjs`);
      process.exit(1);
    }
    console.log(`links up to date (version ${v})`);
  } else {
    for (const [f, text] of Object.entries(changes)) writeFileSync(join(ROOT, f), text);
    console.log(`version ${v}: ${Object.keys(changes).length ? `stamped ${Object.keys(changes).join(", ")}` : "already up to date"}`);
  }
}
