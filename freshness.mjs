// Keeps guides honest about their age. For every guide we keep a fingerprint
// of each cited page's main text (freshness/<slug> in storage). A daily check
// reloads the pages and compares:
//   - same text: nothing to do;
//   - changed text: one model request asks whether the change affects any
//     claim in the guide, and the answer is shown on the guide;
//   - page gone: flagged, since its claims lost their source.
// Agent-written guides with an affecting change are queued, and a daily job
// re-researches one queued guide at a time. Hand-researched guides are
// flagged for a person to update.

import crypto from "node:crypto";
import { fetchUrl, extractUrls, searchAvailable } from "./web-tools.mjs";
import { readJson, writeJson } from "./storage.mjs";

const TEXT_CHARS = 20000; // per page, kept so the next check can say what changed
const DIFF_CHARS = 6000; // sent to the model per changed page
const MAX_ASSESSMENTS = 8; // model requests per daily run (free tier: 50/day)
const MIN_HOURS_BETWEEN_RUNS = 20;
const today = () => new Date().toISOString().slice(0, 10);
const key = (slug) => `freshness/${slug}`;

// ---------- Reading and fingerprinting a page ----------

// Lines that change without the content changing: dates, copyright, counters.
const NOISE = [
  /\b(last )?(updated|modified|edited|published)\b/i,
  /©|\bcopyright\b|all rights reserved/i,
  /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2},? \d{4}\b/i,
  /\b\d{4}-\d{2}-\d{2}\b/,
  /\bwas this (page|article) helpful\b/i,
  /^\[…truncated\]$/,
];

export function normalize(text) {
  return String(text)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "") // markdown images
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1") // markdown links -> their text
    .replace(/https?:\/\/\S+/g, "") // bare URLs (often carry session or tracking IDs)
    .replace(/\b\d{8,}\b/g, "") // long IDs that change on every load
    .split(/\n+/)
    .map((l) => l.replace(/^[\s>#*\-+|]+/, "").replace(/[*_`|]+/g, "").replace(/\s+/g, " ").trim())
    .filter((l) => l.length > 2 && !NOISE.some((re) => re.test(l)))
    .join("\n")
    .slice(0, TEXT_CHARS);
}

const hash = (text) => crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
const words = (t) => t.split(/\s+/).filter(Boolean).length;

/** Read pages as normalized text. Returns Map url -> {text} or {error}. */
export async function readPages(urls) {
  const out = new Map();
  const queue = [...urls];
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (queue.length) {
      const url = queue.shift();
      try {
        const p = await fetchUrl(url);
        out.set(url, words(p.content) >= 120 ? { text: normalize(p.content) } : { error: "too little text", thin: true });
      } catch (e) {
        out.set(url, { error: e.message, gone: /HTTP (404|410)/.test(e.message) });
      }
    }
  }));
  // Pages that need JavaScript or block plain fetches: try Tavily Extract.
  const retry = [...out].filter(([, r]) => r.error && !r.gone).map(([u]) => u);
  if (retry.length && searchAvailable()) {
    try {
      for (const r of await extractUrls(retry)) {
        if (words(r.content) >= 100) out.set(r.url, { text: normalize(r.content) });
      }
    } catch {}
  }
  return out;
}

const sourceUrls = (guide) => [...new Set((guide.sources ?? []).map((s) => s.url).filter((u) => /^https?:/.test(u)))];

/** Record the current text of every source as this guide's baseline. */
export async function baseline(slug, guide, source = "generated") {
  const urls = sourceUrls(guide);
  const pages = await readPages(urls);
  const record = { slug, baseline_at: today(), last_check: today(), status: "current", queued: false, sources: {} };
  for (const url of urls) {
    const p = pages.get(url);
    record.sources[url] = p?.text
      ? { hash: hash(p.text), text: p.text, status: "same", read_at: today() }
      : p?.gone
        ? { status: "gone", changed_at: today(), note: p.error, read_at: today() } // a cited page that is already dead
        : { status: "unreadable", note: p?.error ?? "not read", read_at: today() };
  }
  if (Object.values(record.sources).some((s) => s.status === "gone")) {
    record.status = "affected";
    record.queued = source === "generated";
  }
  await writeJson(key(slug), record);
  return record;
}

// ---------- Comparing ----------

function lineDiff(oldText, newText) {
  const a = new Set(oldText.split("\n"));
  const b = new Set(newText.split("\n"));
  const removed = [...a].filter((l) => !b.has(l));
  const added = [...b].filter((l) => !a.has(l));
  let out = "";
  for (const l of removed) { if (out.length > DIFF_CHARS / 2) break; out += `- ${l}\n`; }
  let addOut = "";
  for (const l of added) { if (addOut.length > DIFF_CHARS / 2) break; addOut += `+ ${l}\n`; }
  return { text: out + addOut, removed: removed.length, added: added.length };
}

export function claimsOf(guide) {
  const v = guide.verdict;
  return [
    `Difficulty ${v.difficulty}/5 (${v.difficulty_label}): ${v.difficulty_reason}`,
    `Time to first connection: ${v.time_to_first_connection}`,
    `Time to production: ${v.time_to_production}`,
    `Biggest blocker: ${v.biggest_blocker}`,
    ...guide.stages.map((s) => `Stage "${s.name}" (${s.time}): ${s.unlocks}. ${s.restrictions.join("; ")}`),
    ...guide.requirements.map((r) => `Requirement: ${r.item}`),
    ...guide.scopes.map((s) => `Scope ${s.scope}: ${s.purpose} (review risk ${s.review_risk})`),
    ...guide.steps.map((s) => `Step "${s.title}": ${s.instruction}`),
  ].join("\n").slice(0, 8000);
}

/** One model request: does this change to a source affect any claim in the guide? */
async function assess(guide, url, diff) {
  if (!process.env.OPENROUTER_API_KEY) return { affects: null, summary: "Not assessed: no model key on the server." };
  const prompt = `A guide about setting up an OAuth app for ${guide.app.name} cites the page ${url}. The page has changed since the guide was written. Lines starting with "-" were removed and lines starting with "+" were added (only changed lines are shown).

CHANGES:
${diff}

THE GUIDE'S CLAIMS:
${claimsOf(guide)}

Does the change make any of the guide's claims wrong or incomplete? Ignore wording, navigation, layout and unrelated sections.
Answer with JSON only: {"affects": true or false, "summary": "one or two plain sentences on what changed", "claims": ["each affected claim, quoted briefly"]}`;
  try {
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, "Content-Type": "application/json", "X-Title": "OAuth Setup Guides" },
      body: JSON.stringify({
        model: process.env.OPENROUTER_MODEL || "nvidia/nemotron-3-ultra-550b-a55b:free",
        models: [process.env.OPENROUTER_MODEL || "nvidia/nemotron-3-ultra-550b-a55b:free", "google/gemma-4-31b-it:free"],
        messages: [{ role: "user", content: prompt }],
      }),
      signal: AbortSignal.timeout(90000),
    });
    const body = await res.json();
    const text = body.choices?.[0]?.message?.content ?? "";
    const json = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
    return {
      affects: json.affects === true,
      summary: String(json.summary ?? "").slice(0, 400),
      claims: Array.isArray(json.claims) ? json.claims.map(String).slice(0, 5) : [],
    };
  } catch (e) {
    return { affects: null, summary: `Not assessed: the model check failed (${e.message}).` };
  }
}

/**
 * Check one guide against its baseline. Writes the updated record.
 * `budget` is shared across guides: {assessments: n} model requests left.
 */
export async function checkGuide(slug, guide, { source, budget = { assessments: MAX_ASSESSMENTS } } = {}) {
  const prev = await readJson(key(slug));
  if (!prev) return { slug, ...(await baseline(slug, guide, source)), baselined: true };

  const urls = sourceUrls(guide);
  const pages = await readPages(urls);
  const record = { ...prev, last_check: today(), sources: { ...prev.sources } };
  for (const url of urls) {
    const old = prev.sources[url];
    const now = pages.get(url);
    if (!old || (old.status === "unreadable" && now?.text)) {
      // New source, or one we could never read before: start its baseline now.
      record.sources[url] = now?.text
        ? { hash: hash(now.text), text: now.text, status: "same", read_at: today() }
        : { status: "unreadable", note: now?.error ?? "not read", read_at: today() };
      continue;
    }
    if (now?.gone) {
      record.sources[url] = { ...old, status: "gone", changed_at: old.status === "gone" ? old.changed_at : today(), note: now.error };
      continue;
    }
    if (!now?.text) continue; // temporary failure: keep the last state
    const h = hash(now.text);
    if (h === old.hash) {
      if (old.status === "gone") record.sources[url] = { ...old, status: "same" };
      continue;
    }
    // Changed. Keep the original baseline text until the change is settled
    // (re-research or a person accepting it), so repeated checks compare against
    // what the guide was written from.
    if (old.status === "changed" && old.new_hash === h) continue; // already assessed
    const diff = lineDiff(old.text ?? "", now.text);
    let assessment;
    if (budget.assessments > 0) {
      budget.assessments--;
      assessment = await assess(guide, url, diff.text);
    } else {
      assessment = { affects: null, summary: "Not assessed yet: today's model-check budget ran out." };
    }
    if (assessment.affects === false) {
      // The model says the guide still holds: accept today's text as the new
      // baseline, and keep a note of the change.
      record.sources[url] = {
        hash: h, text: now.text, status: "same", read_at: today(),
        last_change: { date: today(), summary: assessment.summary },
      };
      continue;
    }
    record.sources[url] = {
      ...old,
      status: "changed",
      changed_at: today(),
      new_hash: h,
      lines_removed: diff.removed,
      lines_added: diff.added,
      assessment: { ...assessment, checked_at: today() },
    };
  }

  const states = Object.values(record.sources);
  // Developer reports the AI check confirmed (reports.mjs) keep the guide flagged until it is researched again.
  const affected = states.some((s) => s.status === "gone" || (s.status === "changed" && s.assessment?.affects !== false)) || Boolean(record.reports?.length);
  record.status = affected ? "affected" : states.some((s) => s.status === "changed") ? "changed" : "current";
  record.queued = affected && source === "generated";
  await writeJson(key(slug), record);
  return { slug, ...record };
}

/** What the API and pages show: no stored page text. */
export async function freshnessSummary(slug) {
  const r = await readJson(key(slug));
  if (!r) return null;
  return {
    last_check: r.last_check ?? r.reports?.at(-1)?.changed_at,
    baseline_at: r.baseline_at,
    status: r.status,
    queued: Boolean(r.queued),
    changes: Object.entries(r.sources ?? {})
      .filter(([, s]) => s.status === "changed" || s.status === "gone")
      .map(([url, s]) => ({
        url,
        status: s.status,
        changed_at: s.changed_at,
        affects: s.status === "gone" ? null : s.assessment?.affects ?? null,
        summary: s.status === "gone" ? `The page no longer loads (${s.note ?? "not found"}).` : s.assessment?.summary ?? "",
        claims: s.assessment?.claims ?? [],
      }))
      .concat((r.reports ?? []).map((x) => ({ url: x.url, status: "reported", changed_at: x.changed_at, affects: true, summary: x.summary, claims: x.claims, report_id: x.id }))),
  };
}

// ---------- Daily run ----------

export async function dailyCheck(allGuides, { force = false, log = () => {} } = {}) {
  const state = (await readJson("freshness/_state")) ?? {};
  if (!force && state.last_run && Date.now() - Date.parse(state.last_run) < MIN_HOURS_BETWEEN_RUNS * 36e5) {
    return { skipped: true, reason: `Last run ${state.last_run}; runs at most once every ${MIN_HOURS_BETWEEN_RUNS} hours.` };
  }
  await writeJson("freshness/_state", { ...state, last_run: new Date().toISOString() });
  const budget = { assessments: MAX_ASSESSMENTS };
  const results = [];
  for (const [slug, source, guide] of allGuides) {
    const r = await checkGuide(slug, guide, { source, budget });
    log(`${slug}: ${r.baselined ? "baseline recorded" : r.status}`);
    results.push({ slug, status: r.baselined ? "baselined" : r.status, queued: r.queued });
  }
  return { skipped: false, results, model_checks_used: MAX_ASSESSMENTS - budget.assessments };
}

/** The oldest queued agent-written guide, for the daily re-research job. */
export async function nextQueued(slugs) {
  let pick = null;
  for (const slug of slugs) {
    const r = await readJson(key(slug));
    if (r?.queued && (!pick || r.last_check < pick.last_check)) pick = { slug, last_check: r.last_check };
  }
  return pick?.slug ?? null;
}
