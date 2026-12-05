// Run the source-change check from the command line.
//   npm run freshness            check every guide (records a baseline the first time)
//   npm run freshness -- figma   one or more guides
//   npm run freshness -- --baseline figma   reset a guide's baseline to today's pages
// Uses local files in data/freshness/, or Vercel Blob when BLOB_READ_WRITE_TOKEN is set.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkGuide, baseline, freshnessSummary } from "../freshness.mjs";

const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data");
const args = process.argv.slice(2);
const reset = args.includes("--baseline");
const only = args.filter((a) => !a.startsWith("--"));

const guides = [];
for (const [dir, source] of [["library", "library"], ["generated", "generated"]]) {
  for (const f of fs.readdirSync(path.join(DATA, dir)).filter((f) => f.endsWith(".json"))) {
    const slug = f.slice(0, -5);
    if (only.length && !only.includes(slug)) continue;
    guides.push([slug, source, JSON.parse(fs.readFileSync(path.join(DATA, dir, f), "utf8"))]);
  }
}

const budget = { assessments: 8 };
for (const [slug, source, guide] of guides) {
  if (reset) {
    await baseline(slug, guide, source);
    console.log(`${slug}: baseline reset`);
    continue;
  }
  const r = await checkGuide(slug, guide, { source, budget });
  const f = await freshnessSummary(slug);
  console.log(`${slug}: ${r.baselined ? "baseline recorded" : f.status}${f.queued ? " (queued for re-research)" : ""}`);
  for (const c of f.changes) console.log(`  ${c.status === "gone" ? "GONE" : c.affects ? "AFFECTS" : c.affects === false ? "changed" : "unassessed"} ${c.url}\n    ${c.summary}`);
}
