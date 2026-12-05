// Curated official doc pages per app (data/sources.json). When a request matches
// one, the pages are read up front, so the model starts with the evidence instead
// of spending free-tier requests on searching and guessing URLs.

import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { fetchUrl, extractUrls, searchAvailable } from "./web-tools.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
// On Vercel only the temp folder is writable, and it lasts only as long as the instance.
const CACHE = process.env.VERCEL ? path.join(os.tmpdir(), "guide-cache") : path.join(here, "data", "cache");
const CACHE_DAYS = 7;
const PAGE_CHARS = 12000; // per page, to keep the first request a reasonable size
const MIN_WORDS = 150; // below this a fetched page is treated as empty (JavaScript-only or blocked)
export const SOURCES = JSON.parse(await fs.readFile(path.join(here, "data", "sources.json"), "utf8"));

const norm = (s) => String(s).toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[^a-z0-9]/g, "");

/** The curated entry for an app name, slug or website, or null. */
export function findSource(query) {
  const q = norm(query);
  for (const [slug, s] of Object.entries(SOURCES)) {
    if ([slug, s.name, s.website, s.website.split("/")[0].replace(/\.[a-z]+$/, "")].some((k) => norm(k) === q)) return { slug, ...s };
  }
  return null;
}

const words = (t) => t.split(/\s+/).filter(Boolean).length;

// Same page if host and path match, ignoring trailing slashes, query and hash.
const samePage = (a, b) => {
  const k = (u) => { const x = new URL(u); return x.host.replace(/^www\./, "") + x.pathname.replace(/\/+$/, ""); };
  return k(a) === k(b);
};

async function cached(url, fresh) {
  const file = path.join(CACHE, crypto.createHash("sha1").update(url).digest("hex") + ".json");
  if (fresh) return { file };
  try {
    const hit = JSON.parse(await fs.readFile(file, "utf8"));
    if (Date.now() - hit.at < CACHE_DAYS * 864e5) return { ...hit, file };
  } catch {}
  return { file };
}

/**
 * Read every curated page for an entry (plus its Composio toolkit page).
 * Order: disk cache (skipped when `fresh`), then a plain fetch, then Tavily
 * Extract for pages that are blocked or render with JavaScript.
 * Returns { pages: [{url, final_url, title, content, read_on}], failed: [{url, reason}] }.
 */
export async function preload(entry, onProgress = () => {}, { fresh = false } = {}) {
  const urls = [...entry.urls, `https://docs.composio.dev/toolkits/${entry.composio}`];
  await fs.mkdir(CACHE, { recursive: true });
  const pages = await Promise.all(urls.map(async (url) => {
    const c = await cached(url, fresh);
    if (c.content) return { url, final_url: c.final_url ?? url, title: c.title, content: c.content, read_on: c.read_on, cache: c.file, from: "cache" };
    try {
      const p = await fetchUrl(url);
      if (words(p.content) >= MIN_WORDS) return { url, final_url: p.url, title: p.title, content: p.content, cache: c.file, from: "fetch" };
      return { url, cache: c.file, from: null, reason: `only ${words(p.content)} words of text` };
    } catch (e) {
      return { url, cache: c.file, from: null, reason: e.message };
    }
  }));

  const missing = pages.filter((p) => !p.from);
  if (missing.length && searchAvailable()) {
    try {
      const got = await extractUrls(missing.map((p) => p.url));
      for (const p of missing) {
        const r = got.find((g) => g.url === p.url);
        if (r && words(r.content) >= 100) Object.assign(p, { final_url: p.url, title: r.title, content: r.content, from: "extract" });
      }
    } catch (e) {
      onProgress({ kind: "note", text: `Couldn't read a page: ${e.message}` });
    }
  }

  const today = new Date().toISOString().slice(0, 10);
  const ok = [];
  const failed = [];
  for (const p of pages) {
    onProgress({ kind: "fetch", text: p.url });
    if (!p.from) {
      failed.push({ url: p.url, reason: p.reason ?? "no readable text" });
      onProgress({ kind: "result", ref: p.url, text: "failed" });
      continue;
    }
    if (p.from !== "cache") p.read_on = today;
    p.content = p.content.length > PAGE_CHARS ? p.content.slice(0, PAGE_CHARS) + "\n[…truncated]" : p.content;
    if (p.from !== "cache") {
      await fs.writeFile(p.cache, JSON.stringify({ at: Date.now(), final_url: p.final_url, title: p.title, content: p.content, read_on: p.read_on }));
    }
    const moved = !samePage(p.url, p.final_url);
    onProgress({ kind: "result", ref: p.url, text: (p.from === "cache" ? "from cache" : "page read") + (moved ? ` (moved to ${p.final_url})` : "") });
    ok.push({ url: p.url, final_url: p.final_url, moved, title: p.title ?? "", content: p.content, read_on: p.read_on, from: p.from });
  }
  return { pages: ok, failed };
}

/** The preloaded pages as a block of text for the model's first message. */
export function pagesAsText(pages) {
  return pages.map((p) => `### ${p.final_url}\nTitle: ${p.title}\nRead on: ${p.read_on}\n\n${p.content}`).join("\n\n---\n\n");
}

/**
 * The research request for an app. For a curated app it includes the preloaded
 * pages and asks the model to stay within them; otherwise it is a bare request.
 * `fresh` skips the page cache (used by Re-research).
 */
export async function firstMessage(appQuery, onProgress, { fresh = false } = {}) {
  const today = new Date().toISOString().slice(0, 10);
  const entry = findSource(appQuery);
  if (!entry) return { curated: false, content: `Today is ${today}. Build the OAuth setup guide for: ${appQuery}` };
  onProgress({ kind: "note", text: `Reading the checked ${entry.name} doc pages${fresh ? " again" : ""}` });
  const { pages, failed } = await preload(entry, onProgress, { fresh });

  const failedText = failed.length
    ? `\n\nThese verified pages could not be read today (moved, removed or blocked):\n${failed.map((f) => `- ${f.url} (${f.reason})`).join("\n")}\nFind their current versions first: search for the topic on the same site, or fetch the site's docs home. Cite the page you actually read, not the old URL. You may make up to 2 searches and 3 fetches in total.`
    : "";
  if (failed.length) onProgress({ kind: "note", text: `${failed.length} checked page${failed.length === 1 ? "" : "s"} didn't load; the agent will look for the current version` });

  return {
    curated: true,
    content: `Today is ${today}. Build the OAuth setup guide for: ${entry.name} (${entry.website}). Composio toolkit slug: ${entry.composio}.

The official pages below were already read for you from a verified list of links. Base the guide on them: cite their URLs as sources and evidence, dated with their "Read on" date. Do not search for or fetch pages you already have. Only if a required section is still uncovered, make at most 2-3 targeted tool calls; otherwise call submit_guide straight away.${failedText}

${pagesAsText(pages)}`,
  };
}
