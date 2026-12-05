// Review developers' problem reports.
//   npm run reports                      list open reports for every guide
//   npm run reports -- figma             one guide (all statuses)
//   npm run reports -- figma <id> fixed "Updated step 3"   close a report (fixed | rejected)
// Screenshots are saved to data/reports-download/ so you can open them.
// Uses Vercel Blob when BLOB_READ_WRITE_TOKEN is set, else data/reports/.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { listReports, setStatus } from "../reports.mjs";
import { readFile } from "../storage.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "data", "reports-download");
const [slug, id, status, note] = process.argv.slice(2);

if (status) {
  if (!["fixed", "rejected", "open"].includes(status)) throw new Error("Status must be fixed, rejected or open");
  const r = await setStatus(slug, id, status, note);
  console.log(r ? `${slug}/${id}: ${status}` : `No report ${slug}/${id}`);
  process.exit(0);
}

const slugs = slug
  ? [slug]
  : [...new Set(["library", "generated"].flatMap((d) => fs.readdirSync(path.join(ROOT, "data", d)).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5))))];
let n = 0;
for (const s of slugs) {
  for (const r of await listReports(s)) {
    if (!slug && r.status !== "open") continue;
    n++;
    let shot = "";
    if (r.screenshot) {
      const buf = await readFile(r.screenshot);
      if (buf) {
        fs.mkdirSync(OUT, { recursive: true });
        const file = path.join(OUT, `${s}-${path.basename(r.screenshot)}`);
        fs.writeFileSync(file, buf);
        shot = `\n  screenshot: ${path.relative(ROOT, file)}`;
      }
    }
    console.log(`${s}/${r.id} [${r.status}] ${r.created.slice(0, 16).replace("T", " ")}${r.section ? ` (${r.section})` : ""}\n  ${r.what.replace(/\n/g, "\n  ")}\n  link: ${r.link}${shot}\n`);
  }
}
if (!n) console.log("No open reports.");
