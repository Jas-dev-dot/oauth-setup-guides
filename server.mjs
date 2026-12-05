// OAuth Setup Guides: a small Node server with no framework.
//   GET  /                     library + "generate a guide" form
//   GET  /guide/:slug          a guide page (rendered client-side from JSON)
//   GET  /api/guides           summaries of every guide
//   GET  /api/guides/:slug     one guide as JSON
//   GET  /api/apps             apps for the picker: library guides + apps with verified doc links
//   GET  /api/generate?app=…   Server-Sent Events: live research progress, then the new slug
//   POST /api/reports/:slug    a developer's problem report (text, link, optional screenshot)

import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { slugify, validate } from "./schema.mjs";
import { runProbes } from "./probes.mjs";
import { SOURCES, findSource } from "./sources.mjs";
import { readGenerated, saveGenerated, listGenerated } from "./storage.mjs";
import { baseline, freshnessSummary, dailyCheck, nextQueued } from "./freshness.mjs";
import { createReport, publicReports, listReports, setStatus } from "./reports.mjs";
import { applyEdits, archiveEdits } from "./edits.mjs";
import { notify, SITE } from "./notify.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(here, "public");
const LIBRARY = path.join(here, "data", "library");
const PORT = Number(process.env.PORT) || 3000;

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };

// A hand-researched guide wins, unless the agent has researched the same app
// again more recently (for example after its sources changed).
async function readGuideRaw(slug) {
  if (!/^[a-z0-9-]+$/.test(slug)) return null;
  let lib = null;
  try {
    lib = JSON.parse(await fs.readFile(path.join(LIBRARY, `${slug}.json`), "utf8"));
  } catch {}
  const gen = await readGenerated(slug).catch(() => null);
  const g = gen && (!lib || (gen.last_verified ?? "") > (lib.last_verified ?? "")) ? { ...gen, slug, source: "generated" } : lib ? { ...lib, slug, source: "library" } : null;
  // Corrections the AI made from developers' reports (edits.mjs).
  if (g) g.revisions = await applyEdits(slug, g);
  return g;
}

async function readGuide(slug) {
  const g = await readGuideRaw(slug);
  if (g) {
    g.freshness = await freshnessSummary(slug).catch(() => null);
    g.reports = await publicReports(slug).catch(() => []);
  }
  return g;
}

async function allGuides() {
  const out = [];
  const seen = new Set();
  for (const file of await fs.readdir(LIBRARY).catch(() => [])) {
    if (!file.endsWith(".json")) continue;
    try {
      const slug = file.slice(0, -5);
      const g = await readGuideRaw(slug);
      if (g) { out.push([slug, g.source, g]); seen.add(slug); }
    } catch (err) {
      console.error(`Skipping ${file}: ${err.message}`);
    }
  }
  for (const [slug, g] of await listGenerated()) if (!seen.has(slug)) out.push([slug, "generated", g]);
  return out;
}

async function listGuides() {
  const out = [];
  for (const [slug, source, g] of await allGuides()) {
      try {
        out.push({
          slug,
          source,
          name: g.app.name,
          category: g.app.category ?? "",
          difficulty: g.verdict.difficulty,
          difficulty_label: g.verdict.difficulty_label,
          time_to_production: g.verdict.time_to_production,
          biggest_blocker: g.verdict.biggest_blocker,
          confidence: g.verdict.confidence,
          last_verified: g.last_verified,
          freshness: await freshnessSummary(slug)
            .then((f) => f && { status: f.status, last_check: f.last_check, queued: f.queued })
            .catch(() => null),
        });
      } catch (err) {
        console.error(`Skipping ${slug}: ${err.message}`);
      }
  }
  return out.sort((a, b) => a.difficulty - b.difficulty || a.name.localeCompare(b.name));
}

function send(res, status, body, type = "application/json") {
  res.writeHead(status, { "Content-Type": type });
  res.end(type === "application/json" ? JSON.stringify(body) : body);
}

// One generation per slug at a time; later requests for the same app join it.
const running = new Map();

function research(slug, query, onProgress, fresh, trigger = "someone on the site") {
  const started = Date.now();
  const job = (async () => {
    const { generateGuide, PROVIDER } = await import("./agent.mjs");
    const guide = await generateGuide(query, onProgress, { fresh });
    guide.last_verified = new Date().toISOString().slice(0, 10);
    const model = PROVIDER === "openrouter"
      ? process.env.OPENROUTER_MODEL || "nvidia/nemotron-3-ultra-550b-a55b:free"
      : process.env.GUIDE_MODEL || "claude-opus-5-5";
    await runProbes(guide, slug, onProgress);
    guide.verified_by = `live agent research with ${model}, plus automatic setup checks (no account or OAuth app created)`;
    await saveGenerated(slug, guide);
    onProgress({ kind: "note", text: "Saving a fingerprint of each source, to spot future changes" });
    await baseline(slug, guide).catch((e) => console.error(`baseline ${slug}: ${e.message}`));
    // A full re-research replaces corrections made from reports, and settles the reports behind them.
    await archiveEdits(slug).catch(() => {});
    for (const r of await listReports(slug).catch(() => []))
      if (r.status === "applied" || (r.status === "open" && r.check?.verdict === "correct"))
        await setStatus(slug, r.id, "fixed", "Guide researched again from current pages").catch(() => {});
    const v = guide.verdict;
    await notify({
      title: `${guide.app.name} guide ${fresh ? "researched again" : "researched"}`,
      message: [
        `**${fresh ? "A guide was researched again" : "A new guide was researched"}** by ${trigger}, in ${Math.round((Date.now() - started) / 1000)} s.`,
        `**Asked for:** ${query}`,
        `**Difficulty:** ${v.difficulty} of 5 (${v.difficulty_label}) · **Time to production:** ${v.time_to_production}`,
        `**Biggest blocker:** ${v.biggest_blocker}`,
      ].join("\n"),
      click: `${SITE}/guide/${slug}`,
      tags: ["mag"],
      email: false, // push only: research can be frequent
    });
    return slug;
  })().catch(async (err) => {
    await notify({ title: `Research failed: ${query}`, message: `${err.message}`.slice(0, 500), tags: ["x"], email: false });
    throw err;
  }).finally(() => running.delete(slug));
  running.set(slug, job);
  return job;
}

// Scheduled jobs (vercel.json "crons"). Vercel calls them with
// "Authorization: Bearer $CRON_SECRET" when CRON_SECRET is set. Without it they
// stay open, but the source check runs at most once every 20 hours and the refresh job
// only works through the queue, so an early call costs nothing extra.
function cronAuthorized(req) {
  const secret = process.env.CRON_SECRET;
  return !secret || req.headers.authorization === `Bearer ${secret}`;
}

async function handleCron(req, res, job) {
  if (!cronAuthorized(req)) return send(res, 401, { error: "Unauthorized" });
  if (job === "freshness") return send(res, 200, await dailyCheck(await allGuides(), { log: console.log }));
  if (job === "refresh") {
    const generated = (await allGuides()).filter(([, source]) => source === "generated").map(([slug]) => slug);
    const slug = await nextQueued(generated);
    if (!slug) return send(res, 200, { refreshed: null, reason: "Nothing queued" });
    if (running.has(slug)) return send(res, 200, { refreshed: null, reason: `${slug} is already being researched` });
    const g = await readGuideRaw(slug);
    await research(slug, g.app.name, () => {}, true, "the daily refresh job");
    return send(res, 200, { refreshed: slug });
  }
  send(res, 404, { error: "Unknown job" });
}

function readBody(req, limit = 4_400_000) {
  return new Promise((resolve, reject) => {
    if (req.body !== undefined) return resolve(typeof req.body === "string" ? req.body : JSON.stringify(req.body));
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { reject(new Error("The report is too large. Use a smaller screenshot.")); req.destroy(); }
      else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function handleReport(req, res, slug) {
  if (req.method !== "POST") return send(res, 405, { error: "Use POST" });
  const guide = await readGuideRaw(slug);
  if (!guide) return send(res, 404, { error: "Guide not found" });
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch (err) {
    return send(res, 400, { error: err.message.startsWith("The report") ? err.message : "The report couldn't be read." });
  }
  const ip = String(req.headers["x-forwarded-for"] ?? req.socket?.remoteAddress ?? "").split(",")[0].trim();
  try {
    send(res, 201, await createReport(slug, guide, body, ip));
  } catch (err) {
    send(res, 400, { error: err.message });
  }
}

async function handleGenerate(req, res, url) {
  const query = (url.searchParams.get("app") || "").trim().slice(0, 200);
  const force = url.searchParams.get("force") === "1";
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  const emit = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  if (!query) return emit("error", { message: "Enter an app name or website." }), res.end();
  const slug = findSource(query)?.slug ?? slugify(query);
  if (!slug) return emit("error", { message: "That doesn't look like an app name." }), res.end();

  if (!force && (await readGuide(slug))) {
    emit("done", { slug, cached: true });
    return res.end();
  }

  const listeners = new Set();
  const onProgress = (p) => listeners.forEach((fn) => fn(p));
  const mine = (p) => emit("progress", p);
  listeners.add(mine);
  req.on("close", () => listeners.delete(mine));

  let job = running.get(slug);
  if (!job) {
    emit("progress", { kind: "note", text: `Starting research on ${query}` });
    job = research(slug, query, onProgress, force);
  } else {
    emit("progress", { kind: "note", text: "Someone is already researching this app; following that run" });
  }

  try {
    emit("done", { slug: await job });
  } catch (err) {
    console.error(err);
    const { default: Anthropic } = await import("@anthropic-ai/sdk");
    let message = err.message || "Generation failed.";
    if (err instanceof Anthropic.AuthenticationError || /apiKey|authToken|credentials|API_KEY is not set/.test(message)) {
      message = "The server has no API key. Put OPENROUTER_API_KEY=... (or ANTHROPIC_API_KEY=...) in app/.env, then restart the server.";
    } else if (err instanceof Anthropic.RateLimitError) {
      message = "Rate limited by the Anthropic API. Try again in a minute.";
    }
    emit("error", { message });
  }
  res.end();
}

// The request handler. server.mjs runs it with http.createServer; on Vercel,
// api/index.mjs exports it as the function.
export async function handler(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;
  try {
    if (p === "/api/guides") return send(res, 200, await listGuides());
    if (p.startsWith("/api/guides/")) {
      const g = await readGuide(p.slice("/api/guides/".length));
      return g ? send(res, 200, g) : send(res, 404, { error: "Guide not found" });
    }
    if (p === "/api/apps") {
      const guides = await listGuides();
      const library = guides.filter((g) => g.source === "library").map((g) => ({ slug: g.slug, name: g.name, category: g.category }));
      const verified = Object.entries(SOURCES).map(([slug, s]) => ({
        slug, name: s.name, category: s.category, pages: s.urls.length + 1,
        has_guide: guides.some((g) => g.slug === slug),
      }));
      return send(res, 200, { library, verified: verified.sort((a, b) => a.name.localeCompare(b.name)) });
    }
    if (p === "/api/generate") return handleGenerate(req, res, url);
    if (p.startsWith("/api/reports/")) return handleReport(req, res, p.slice("/api/reports/".length));
    if (p.startsWith("/api/cron/")) return handleCron(req, res, p.slice("/api/cron/".length));
    if (p === "/" ) return send(res, 200, await fs.readFile(path.join(PUBLIC, "index.html")), TYPES[".html"]);
    if (p.startsWith("/guide/")) return send(res, 200, await fs.readFile(path.join(PUBLIC, "guide.html")), TYPES[".html"]);

    const file = path.join(PUBLIC, path.normalize(p).replace(/^([/\\])+/, ""));
    if (!file.startsWith(PUBLIC + path.sep)) return send(res, 404, "Not found", "text/plain");
    const body = await fs.readFile(file).catch(() => null);
    if (!body) return send(res, 404, "Not found", "text/plain");
    send(res, 200, body, TYPES[path.extname(file)] ?? "application/octet-stream");
  } catch (err) {
    console.error(err);
    if (!res.headersSent) send(res, 500, { error: "Server error" });
  }
}

// Run as a local server only when started directly (node server.mjs).
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
// Validate the library at startup so a broken hand-written guide is caught early.
for (const g of await listGuides()) {
  const full = await readGuide(g.slug);
  const errors = validate(full);
  if (errors.length) console.warn(`[${g.slug}] ${errors.length} schema problem(s):\n  ${errors.join("\n  ")}`);
}

http.createServer(handler).listen(PORT, () => console.log(`OAuth Setup Guides running at http://localhost:${PORT}`));
}
