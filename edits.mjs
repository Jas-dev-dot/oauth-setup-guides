// Corrections the AI makes to a guide from developers' reports.
//
// The guide files are never rewritten. Each correction is stored as an overlay
// (edits/<slug>) of text changes keyed by field path, such as
// "steps[2].instruction", with the text before and after. readGuide applies the
// overlay, so the page shows the corrected text, and the earlier text stays one
// click away. When the guide is researched again from scratch the overlay is
// archived, because the new research replaces it.

import { readJson, writeJson } from "./storage.mjs";

const key = (slug) => `edits/${slug}`;

// Every text field a correction may change, as [path, label, value].
export function editableFields(g) {
  const out = [];
  const add = (path, label, value) => typeof value === "string" && out.push([path, label, value]);
  const v = g.verdict ?? {};
  add("verdict.difficulty_reason", "Why this difficulty", v.difficulty_reason);
  add("verdict.time_to_first_connection", "Time to first connection", v.time_to_first_connection);
  add("verdict.time_to_production", "Time to full production", v.time_to_production);
  add("verdict.hands_on_effort", "Your effort", v.hands_on_effort);
  add("verdict.biggest_blocker", "Biggest blocker", v.biggest_blocker);
  add("verdict.advice", "Advice", v.advice);
  (g.stages ?? []).forEach((s, i) => {
    add(`stages[${i}].name`, `Stage ${i + 1}: name`, s.name);
    add(`stages[${i}].time`, `Stage ${i + 1}: time`, s.time);
    add(`stages[${i}].unlocks`, `Stage ${i + 1}: what it unlocks`, s.unlocks);
    (s.restrictions ?? []).forEach((r, j) => add(`stages[${i}].restrictions[${j}]`, `Stage ${i + 1}: restriction ${j + 1}`, r));
  });
  add("need_own_app.summary", "Do you need your own app?", g.need_own_app?.summary);
  (g.need_own_app?.reasons ?? []).forEach((r, i) => add(`need_own_app.reasons[${i}]`, `Own app: reason ${i + 1}`, r));
  (g.requirements ?? []).forEach((r, i) => add(`requirements[${i}].item`, `Requirement ${i + 1}`, r.item));
  (g.steps ?? []).forEach((s, i) => {
    add(`steps[${i}].title`, `Step ${i + 1}: title`, s.title);
    add(`steps[${i}].instruction`, `Step ${i + 1}: instruction`, s.instruction);
    add(`steps[${i}].done_when`, `Step ${i + 1}: done when`, s.done_when);
    add(`steps[${i}].time`, `Step ${i + 1}: time`, s.time);
  });
  (g.scopes ?? []).forEach((s, i) => {
    add(`scopes[${i}].purpose`, `Scope ${s.scope}: use`, s.purpose);
    add(`scopes[${i}].note`, `Scope ${s.scope}: note`, s.note);
  });
  (g.blockers ?? []).forEach((b, i) => {
    add(`blockers[${i}].symptom`, `Blocker ${i + 1}: what you see`, b.symptom);
    add(`blockers[${i}].cause`, `Blocker ${i + 1}: cause`, b.cause);
    add(`blockers[${i}].fix`, `Blocker ${i + 1}: fix`, b.fix);
  });
  (g.rejection_reasons ?? []).forEach((r, i) => add(`rejection_reasons[${i}]`, `Rejection reason ${i + 1}`, r));
  (g.agent_builder_notes ?? []).forEach((r, i) => add(`agent_builder_notes[${i}]`, `Agent note ${i + 1}`, r));
  add("composio.notes", "Composio notes", g.composio?.notes);
  return out;
}

const parse = (path) => path.match(/[^.[\]]+/g).map((p) => (/^\d+$/.test(p) ? Number(p) : p));

function getAt(obj, path) {
  return parse(path).reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

function setAt(obj, path, value) {
  const parts = parse(path);
  const last = parts.pop();
  const parent = parts.reduce((o, k) => (o == null ? undefined : o[k]), obj);
  if (parent == null || typeof parent[last] !== "string") return false;
  parent[last] = value;
  return true;
}

/** Apply stored corrections to a guide (in place). Returns the list shown on the page. */
export async function applyEdits(slug, guide) {
  const rec = await readJson(key(slug)).catch(() => null);
  if (!rec?.revisions?.length) return [];
  const shown = [];
  for (const rev of rec.revisions) {
    const changes = [];
    for (const c of rev.changes) {
      // Apply only where the guide still has the text the correction replaced.
      if (getAt(guide, c.path) === c.before && setAt(guide, c.path, c.after)) changes.push(c);
    }
    if (changes.length) shown.push({ ...rev, changes });
  }
  return shown;
}

/** Turn the model's [{path, after}] into checked changes with the text before. Unknown paths are dropped. */
export function toChanges(guide, proposed) {
  const fields = new Map(editableFields(guide).map(([p, label, value]) => [p, { label, value }]));
  const changes = [];
  for (const p of proposed.slice(0, 6)) {
    const f = fields.get(p.path);
    const after = String(p.after ?? "").trim().slice(0, 1200);
    if (!f || !after || after === f.value) continue;
    changes.push({ path: p.path, label: f.label, before: f.value, after });
  }
  return changes;
}

// What counts as a minor correction the AI may apply on its own: at most two
// fields, none of the headline facts (difficulty, timelines, blocker, advice,
// stage names and times), and no rewrite much longer than the original.
const MAJOR = [/^verdict./, /^stages[d+].(name|time)$/];
export function majorReason(changes) {
  if (changes.length > 2) return `it changes ${changes.length} parts of the guide`;
  const big = changes.find((c) => MAJOR.some((re) => re.test(c.path)));
  if (big) return `it changes a headline fact (${big.label})`;
  const long = changes.find((c) => c.after.length > c.before.length * 1.6 + 120);
  if (long) return `it rewrites "${long.label}" at much greater length`;
  return null;
}

/** Store checked changes as one revision. Returns it, or null when there is nothing to change. */
export async function saveRevision(slug, guide, { changes, reportId, reporter, summary, confirmed }) {
  if (!changes.length) return null;
  const rec = (await readJson(key(slug)).catch(() => null)) ?? { slug, revisions: [] };
  const revision = {
    id: reportId,
    date: new Date().toISOString(),
    by: "AI",
    reporter,
    confirmed, // true when the AI check found the linked page supports the report
    summary,
    changes,
  };
  rec.revisions.push(revision);
  await writeJson(key(slug), rec);
  return revision;
}

/** After a full re-research the overlay no longer applies: keep it for the record, apply nothing. */
export async function archiveEdits(slug) {
  const rec = await readJson(key(slug)).catch(() => null);
  if (!rec?.revisions?.length) return;
  await writeJson(`edits-archive/${slug}-${Date.now()}`, rec);
  await writeJson(key(slug), { slug, revisions: [] });
}

/** The APM rejected the report behind a revision: take its changes out of the guide. */
export async function dropRevision(slug, reportId) {
  const rec = await readJson(key(slug)).catch(() => null);
  if (!rec?.revisions) return;
  rec.revisions = rec.revisions.filter((r) => r.id !== reportId);
  await writeJson(key(slug), rec);
}

/** The APM kept a revision: the page then says a person checked it. */
export async function markReviewed(slug, reportId) {
  const rec = await readJson(key(slug)).catch(() => null);
  const rev = rec?.revisions?.find((r) => r.id === reportId);
  if (!rev) return;
  rev.reviewed = new Date().toISOString();
  await writeJson(key(slug), rec);
}
