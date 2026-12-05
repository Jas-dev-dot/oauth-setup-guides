// Check every verified doc link in data/sources.json: does it still load, with real
// text, at the same address? Reads each page fresh (and refreshes the cache).
//   npm run check-links            all apps
//   npm run check-links -- figma   one or more apps
// Exits with code 1 if any page failed, so it can run on a schedule or in CI.

import { SOURCES, preload } from "../sources.mjs";

const only = process.argv.slice(2);
const slugs = only.length ? only : Object.keys(SOURCES);
const unknown = slugs.filter((s) => !SOURCES[s]);
if (unknown.length) {
  console.error(`Not in data/sources.json: ${unknown.join(", ")}`);
  process.exit(2);
}

let failedTotal = 0;
let movedTotal = 0;
for (const slug of slugs) {
  const { pages, failed } = await preload({ slug, ...SOURCES[slug] }, () => {}, { fresh: true });
  const moved = pages.filter((p) => p.moved);
  const viaExtract = pages.filter((p) => p.from === "extract").length;
  failedTotal += failed.length;
  movedTotal += moved.length;
  const status = failed.length ? "FAIL" : moved.length ? "MOVED" : "ok";
  console.log(`${status.padEnd(6)} ${slug.padEnd(15)} ${pages.length}/${pages.length + failed.length} pages readable${viaExtract ? ` (${viaExtract} via Tavily Extract)` : ""}`);
  for (const f of failed) console.log(`         failed: ${f.url}\n                 ${f.reason}`);
  for (const m of moved) console.log(`         moved:  ${m.url}\n             ->  ${m.final_url}`);
}

console.log(`\n${failedTotal} failed, ${movedTotal} moved across ${slugs.length} app(s).`);
if (failedTotal) console.log("Fix failed links in data/sources.json: find the page's new address on the provider's docs site.");
if (movedTotal) console.log("Moved pages still work through the redirect; update them in data/sources.json when convenient.");
process.exit(failedTotal ? 1 : 0);
