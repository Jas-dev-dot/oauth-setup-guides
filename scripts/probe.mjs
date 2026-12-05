// Run the automatic setup checks (probes.mjs) on guides already on disk and
// save the results into each file's "tested" list.
//   npm run probe              every guide in data/library and data/generated
//   npm run probe -- github    one or more guides
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runProbes } from "../probes.mjs";

const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data");
const files = ["library", "generated"].flatMap((dir) =>
  fs.existsSync(path.join(DATA, dir))
    ? fs.readdirSync(path.join(DATA, dir)).filter((f) => f.endsWith(".json")).map((f) => path.join(DATA, dir, f))
    : [],
);
const only = process.argv.slice(2);
for (const file of files) {
  const slug = path.basename(file, ".json");
  if (only.length && !only.includes(slug)) continue;
  const guide = JSON.parse(fs.readFileSync(file, "utf8"));
  await runProbes(guide, slug);
  fs.writeFileSync(file, JSON.stringify(guide, null, 2) + "\n");
  console.log(`\n${guide.app.name}`);
  for (const t of guide.tested) console.log(`  ${t.action}\n    → ${t.result}`);
  for (const u of guide.unverified.filter((u) => u.from_probe)) console.log(`  ! ${u.claim}`);
}
