// Where live-generated guides are kept.
// - Locally: JSON files in data/generated/.
// - On Vercel (BLOB_READ_WRITE_TOKEN set): Vercel Blob, under guides/<slug>.json,
//   because a Vercel function cannot keep files it writes. Guides bundled in
//   data/generated/ at deploy time are still served, and a newer copy in Blob wins.

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(here, "data", "generated");
const useBlob = () => Boolean(process.env.BLOB_READ_WRITE_TOKEN);

// A store is either private or public, and calls must say which. Try the
// configured one and switch once if the store says otherwise.
let access = process.env.BLOB_ACCESS === "public" ? "public" : "private";
async function withAccess(fn) {
  try {
    return await fn(access);
  } catch (err) {
    if (!/access|public|private/i.test(err.message)) throw err;
    access = access === "private" ? "public" : "private";
    return fn(access);
  }
}

// Generic JSON records, keyed like "guides/zoom" or "freshness/zoom".
// Locally: data/<key>.json. On Vercel: Blob at <key>.json.
const DATA = path.join(here, "data");
const localPath = (key) => path.join(DATA, `${key}.json`);

export async function readJson(key) {
  if (useBlob()) {
    const { get } = await import("@vercel/blob");
    const hit = await withAccess((a) => get(`${key}.json`, { access: a, useCache: false })).catch(() => null);
    if (hit?.stream) return JSON.parse(await new Response(hit.stream).text());
  }
  try {
    return JSON.parse(await fs.readFile(localPath(key), "utf8"));
  } catch {
    return null;
  }
}

export async function writeJson(key, value) {
  const body = JSON.stringify(value, null, 2);
  if (!useBlob()) {
    await fs.mkdir(path.dirname(localPath(key)), { recursive: true });
    return fs.writeFile(localPath(key), body + "\n");
  }
  const { put } = await import("@vercel/blob");
  await withAccess((a) =>
    put(`${key}.json`, body, { access: a, addRandomSuffix: false, allowOverwrite: true, contentType: "application/json", cacheControlMaxAge: 60 })
  );
}

// A binary file (a report's screenshot). Locally data/<key>; on Vercel, Blob at <key>.
export async function writeFile(key, buffer, contentType) {
  if (!useBlob()) {
    const file = path.join(DATA, key);
    await fs.mkdir(path.dirname(file), { recursive: true });
    return fs.writeFile(file, buffer);
  }
  const { put } = await import("@vercel/blob");
  await withAccess((a) => put(key, buffer, { access: a, addRandomSuffix: false, allowOverwrite: true, contentType }));
}

export async function readFile(key) {
  if (useBlob()) {
    const { get } = await import("@vercel/blob");
    const hit = await withAccess((a) => get(key, { access: a, useCache: false })).catch(() => null);
    return hit?.stream ? Buffer.from(await new Response(hit.stream).arrayBuffer()) : null;
  }
  return fs.readFile(path.join(DATA, key)).catch(() => null);
}

/** Every JSON record under a prefix such as "reports/zoom/", as [key, value] pairs. */
export async function listJson(prefix) {
  const keys = new Set();
  const dir = path.join(DATA, prefix);
  for (const f of await fs.readdir(dir).catch(() => [])) if (f.endsWith(".json")) keys.add(prefix + f.slice(0, -5));
  if (useBlob()) {
    const { list } = await import("@vercel/blob");
    let cursor;
    do {
      const page = await list({ prefix, cursor });
      for (const b of page.blobs) if (b.pathname.endsWith(".json")) keys.add(b.pathname.slice(0, -5));
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
  }
  const out = await Promise.all([...keys].map(async (k) => [k, await readJson(k).catch(() => null)]));
  return out.filter(([, v]) => v);
}

// The library was trimmed to five apps on 2026-12-05. Older agent-written guides
// for these apps are ignored (they may still sit in Blob); researching one of
// them again produces a new guide, which is shown as usual.
const RETIRED = new Set(["airtable", "box", "hubspot", "notion", "zoom"]);
const RETIRED_AT = "2026-12-05T18:00:00Z";
const retired = (slug, g) => RETIRED.has(slug) && !((g.researched_at ?? "") > RETIRED_AT);

// Generated guides live under guides/ in Blob and data/generated/ on disk.
export async function readGenerated(slug) {
  let g = null;
  if (useBlob()) g = await readJson(`guides/${slug}`);
  if (!g) {
    try {
      g = JSON.parse(await fs.readFile(path.join(DIR, `${slug}.json`), "utf8"));
    } catch {
      return null;
    }
  }
  return retired(slug, g) ? null : g;
}

export async function saveGenerated(slug, guide) {
  guide = { ...guide, researched_at: new Date().toISOString() };
  if (!useBlob()) {
    await fs.mkdir(DIR, { recursive: true });
    return fs.writeFile(path.join(DIR, `${slug}.json`), JSON.stringify(guide, null, 2));
  }
  return writeJson(`guides/${slug}`, guide);
}

/** Every generated guide as [slug, guide] pairs. */
export async function listGenerated() {
  const slugs = new Set();
  for (const f of await fs.readdir(DIR).catch(() => [])) if (f.endsWith(".json")) slugs.add(f.slice(0, -5));
  if (useBlob()) {
    const { list } = await import("@vercel/blob");
    let cursor;
    do {
      const page = await list({ prefix: "guides/", cursor });
      for (const b of page.blobs) slugs.add(b.pathname.replace(/^guides\//, "").replace(/\.json$/, ""));
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
  }
  const out = await Promise.all([...slugs].map(async (slug) => [slug, await readGenerated(slug).catch(() => null)]));
  return out.filter(([, g]) => g);
}
