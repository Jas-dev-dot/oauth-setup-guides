// Problem reports from developers: "this guide says X, but the provider now does Y".
// Each report is stored with its evidence (a link, and a screenshot if given)
// under reports/<slug>/<id>.
//
// Right after a report arrives, one model request looks at the screenshot, reads
// the page the developer linked, decides whether the report holds up and drafts
// corrected text. The AI applies the correction itself only when all of these hold:
//   - the screenshot proves the report (no screenshot, no automatic change),
//   - the model judges the fix minor, and
//   - the server agrees it is minor (edits.mjs majorReason: at most two fields,
//     no headline facts such as difficulty or timelines).
// The page then shows the new text marked as updated from this developer's
// report, with the previous text one click away. Everything else goes to the
// APM with the AI's verdict and its suggested change, and the guide is left alone.
// The APM is notified about every report either way: a push notification and an
// email copy, with no account or key (notify.mjs: ntfy.sh and FormSubmit.co).
// If RESEND_API_KEY is set, a fuller HTML email also goes out through Resend.
// Reports are also listed by "npm run reports".
//
// Screenshots go to the APM and "npm run reports", never on the public page,
// because anyone can upload one.

import crypto from "node:crypto";
import { readJson, writeJson, writeFile, listJson } from "./storage.mjs";
import { readPages } from "./freshness.mjs";
import { notify, SITE } from "./notify.mjs";
import { editableFields, toChanges, majorReason, saveRevision, dropRevision, markReviewed } from "./edits.mjs";

const APM_EMAIL = process.env.REPORT_EMAIL_TO || "";
const FROM_EMAIL = process.env.REPORT_EMAIL_FROM || "OAuth Setup Guides <onboarding@resend.dev>";
const MODEL = process.env.OPENROUTER_MODEL || "nvidia/nemotron-3-ultra-550b-a55b:free";
// Models that can see images, for reports with a screenshot.
const VISION_MODELS = (process.env.REPORT_VISION_MODELS || "nvidia/nemotron-3.5-super-vl:free,google/gemma-4-31b-it:free").split(",");

const MAX_TEXT = 2000;
const MAX_IMAGE_BYTES = 3_000_000;
const IMAGE_TYPES = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const MAX_OPEN_PER_GUIDE = 100;
const PER_IP_PER_HOUR = 5;

// Per-instance limit. On Vercel each instance keeps its own count, which is
// enough to stop one browser from filling a guide with reports.
const recent = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const times = (recent.get(ip) ?? []).filter((t) => now - t < 36e5);
  if (times.length >= PER_IP_PER_HOUR) return true;
  recent.set(ip, [...times, now]);
  return false;
}

const clean = (s, max) => String(s ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, max);

/**
 * Checks, stores and acts on a report. `guide` is the guide as readers see it
 * (earlier corrections applied). Throws an Error whose message is safe to show.
 */
export async function createReport(slug, guide, body, ip) {
  if (body.website) throw new Error("Report rejected."); // hidden field that only bots fill in
  const name = clean(body.name, 60).replace(/\s+/g, " ");
  const what = clean(body.what, MAX_TEXT);
  const section = clean(body.section, 60);
  const link = clean(body.link, 500);
  if (name.length < 2) throw new Error("Add your name. It's shown next to any change your report makes.");
  if (what.length < 10) throw new Error("Describe what's wrong in at least a sentence.");
  let url;
  try {
    url = new URL(link);
  } catch {}
  if (!url || !/^https?:$/.test(url.protocol)) throw new Error("Add a link (starting with https://) to the page that shows the problem.");

  let image = null;
  if (body.screenshot) {
    const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(body.screenshot);
    if (!m) throw new Error("The screenshot must be a PNG, JPEG or WebP image.");
    const buf = Buffer.from(m[2], "base64");
    if (buf.length > MAX_IMAGE_BYTES) throw new Error("The screenshot is too large (3 MB at most).");
    image = { buf, type: m[1] };
  }

  if (rateLimited(ip)) throw new Error("Too many reports from your connection. Try again in an hour.");
  const open = (await listReports(slug)).filter((r) => r.status === "open");
  if (open.length >= MAX_OPEN_PER_GUIDE) throw new Error("This guide already has many open reports waiting for review.");

  const created = new Date().toISOString();
  const id = `${created.slice(0, 10)}-${crypto.randomBytes(4).toString("hex")}`;
  const screenshot = image ? `reports/${slug}/${id}.${IMAGE_TYPES[image.type]}` : null;
  if (image) await writeFile(screenshot, image.buf, image.type);
  const report = { id, slug, created, status: "open", name, section, what, link: url.toString(), screenshot };
  await writeJson(`reports/${slug}/${id}`, report);

  const { edits, ...check } = await checkReport(guide, report, image, body.screenshot);
  report.check = check;
  const changes = check.verdict === "incorrect" ? [] : toChanges(guide, edits);
  report.decision = decide(check, changes, Boolean(image));
  if (report.decision.apply) {
    const rev = await saveRevision(slug, guide, { changes, reportId: id, reporter: name, summary: check.reason, confirmed: true });
    report.status = "applied";
    report.changes = rev.changes;
  } else {
    report.suggested = changes; // for the APM: what the AI would have changed
    if (check.verdict === "correct") await markNeedsUpdate(slug, guide, report);
  }
  report.email = await notifyApm(guide, report, image);
  await writeJson(`reports/${slug}/${id}`, report);
  return {
    id, status: report.status, check, decision: report.decision,
    changes: report.changes ?? [], suggested: report.suggested ?? [], notified: report.email.status === "sent",
  };
}

// Apply on its own only when the screenshot proves it and the fix is minor.
function decide(check, changes, hasShot) {
  if (check.failed) return { apply: false, why: "the AI check couldn't run" };
  if (check.verdict === "incorrect") return { apply: false, why: "the evidence doesn't support the report" };
  if (!hasShot) return { apply: false, why: "there's no screenshot to prove it" };
  if (!check.screenshot_proves) return { apply: false, why: "the screenshot doesn't clearly show it" };
  if (!changes.length) return { apply: false, why: "the AI couldn't work out the correction" };
  if (!check.minor) return { apply: false, why: "it isn't a minor fix" };
  const major = majorReason(changes);
  if (major) return { apply: false, why: `it isn't a minor fix: ${major}` };
  return { apply: true, why: "the screenshot proves it and the fix is minor" };
}

// ---------- AI check and correction (one model request) ----------

async function checkReport(guide, report, image, dataUrl) {
  const checked = new Date().toISOString();
  if (!process.env.OPENROUTER_API_KEY) return { verdict: "unclear", reason: "Not checked: the server has no model key.", checked, edits: [] };
  const page = (await readPages([report.link])).get(report.link);
  const pageText = page?.text
    ? page.text.slice(0, 12000)
    : `(The linked page could not be read: ${page?.error ?? "unknown error"}. It may need sign-in. Judge from the report and the guide only.)`;
  let fields = "";
  for (const [path, label, value] of editableFields(guide)) {
    const line = `${path} | ${label} | ${value.replace(/\s+/g, " ").slice(0, 500)}\n`;
    if (fields.length + line.length > 14000) break;
    fields += line;
  }
  const prompt = `A developer reports a problem with a guide on setting up an OAuth app for ${guide.app.name}.

THE REPORT${report.section ? ` (about the "${report.section}" section)` : ""}:
${report.what}

THE PAGE THE DEVELOPER LINKED (${report.link}):
${pageText}

THE GUIDE'S TEXT FIELDS (path | what it is | current text):
${fields}
${image ? "THE DEVELOPER'S SCREENSHOT is attached as an image. Read it carefully: it is the main evidence." : "The developer attached NO screenshot."}

Tasks:
1. Decide whether the developer is right. "correct" if the screenshot or the linked page clearly supports the report; "incorrect" if they or the guide clearly show the report is wrong; otherwise "unclear".
2. "screenshot_proves": true only if a screenshot is attached and it plainly shows what the report claims (for example the exact label, setting, limit or message). A screenshot of something unrelated, unreadable or ambiguous does not prove it.
3. Unless the verdict is "incorrect", rewrite the fields the report is about so the guide says what the evidence shows. Change only those fields. Keep each field's style and length, and keep backticks around code. Give the whole new text of each field.
4. "minor": true only for a small, local fix such as a renamed button or field, a menu path, a URL, a small number or limit, or a wording error, in one or two fields. Changes to difficulty, review requirements, timelines, the overall approach, or anything needing several fields are not minor.

Answer with JSON only:
{"verdict": "correct" | "incorrect" | "unclear", "screenshot_proves": true | false, "minor": true | false, "reason": "one or two plain sentences", "screenshot_shows": "what the screenshot shows that matters, briefly, or empty", "guide_claim": "the guide text the report is about, quoted briefly", "page_evidence": "the page text that decides it, quoted briefly, or empty", "edits": [{"path": "steps[2].instruction", "after": "the full corrected text"}]}`;
  const content = image ? [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: dataUrl } }] : prompt;
  const models = image ? VISION_MODELS : [MODEL, "google/gemma-4-31b-it:free"];
  try {
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, "Content-Type": "application/json", "X-Title": "OAuth Setup Guides" },
      body: JSON.stringify({ model: models[0], models, messages: [{ role: "user", content }] }),
      signal: AbortSignal.timeout(120000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const why = res.status === 429 ? "the free model limit for today is used up" : `the model service answered HTTP ${res.status}`;
      return { verdict: "unclear", reason: `The AI check couldn't run (${why}), so a person will review this report.`, checked, edits: [], failed: true };
    }
    const text = body.choices?.[0]?.message?.content ?? "";
    const json = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
    const verdict = ["correct", "incorrect", "unclear"].includes(json.verdict) ? json.verdict : "unclear";
    return {
      verdict,
      reason: String(json.reason ?? "").slice(0, 500),
      screenshot_proves: Boolean(image) && json.screenshot_proves === true,
      minor: json.minor === true,
      screenshot_shows: String(json.screenshot_shows ?? "").slice(0, 300),
      model: body.model,
      guide_claim: String(json.guide_claim ?? "").slice(0, 300),
      page_evidence: String(json.page_evidence ?? "").slice(0, 300),
      page_read: Boolean(page?.text),
      checked,
      edits: Array.isArray(json.edits) ? json.edits.filter((e) => e && typeof e.path === "string").slice(0, 4) : [],
    };
  } catch (e) {
    return { verdict: "unclear", reason: `The automatic check failed (${e.message}).`, checked, edits: [] };
  }
}

// A confirmed report the AI could not turn into a correction flags the guide
// like a changed source: the warning at the top, and the daily re-research queue
// for agent-written guides.
async function markNeedsUpdate(slug, guide, report) {
  const rec = (await readJson(`freshness/${slug}`)) ?? { sources: {} };
  rec.status = "affected";
  rec.queued = guide.source !== "library";
  rec.reports = [...(rec.reports ?? []).filter((r) => r.id !== report.id), {
    id: report.id, url: report.link, changed_at: report.created.slice(0, 10), summary: report.check.reason,
    claims: report.check.guide_claim ? [report.check.guide_claim] : [],
  }];
  await writeJson(`freshness/${slug}`, rec);
}

// ---------- Telling the APM ----------

// Always through ntfy.sh (push plus an email copy, no setup: notify.mjs).
// If RESEND_API_KEY is set, a fuller HTML email goes out through Resend as well.
async function notifyApm(guide, report, image) {
  const c = report.check;
  const list = report.changes?.length ? report.changes : report.suggested ?? [];
  const lines = [
    `**${headline(report)}**`,
    "",
    `**Reported by:** ${report.name}${report.section ? ` · section: ${report.section}` : ""}`,
    `**What's wrong:** ${report.what}`,
    `**Link:** ${report.link}${c.page_read === false ? " (the AI couldn't read it)" : ""}`,
    `**AI verdict:** ${c.verdict}; screenshot proves it: ${c.screenshot_proves ? "yes" : "no"}; minor: ${c.minor ? "yes" : "no"}. ${c.reason}`,
    ...(c.screenshot_shows ? [`**Screenshot shows:** ${c.screenshot_shows}`] : []),
    ...list.flatMap((x) => ["", `**${report.status === "applied" ? "Changed" : "Suggested"}: ${x.label}**`, `Before: ${x.before}`, `After: ${x.after}`]),
    "",
    image ? "The screenshot follows in the next notification." : "No screenshot was attached.",
    `Keep: npm run reports -- ${report.slug} ${report.id} fixed "note"`,
    `Undo: npm run reports -- ${report.slug} ${report.id} rejected "reason"`,
  ];
  const sent = await notify({
    title: `${guide.app.name} guide: ${report.status === "applied" ? "AI made a minor fix from a report" : "report to review"}`,
    message: lines.join("\n"),
    click: `${SITE}/guide/${report.slug}#report`,
    tags: [report.status === "applied" ? "pencil2" : "warning"],
    priority: report.status === "applied" ? 3 : 4,
    image,
  });
  const resend = process.env.RESEND_API_KEY ? await emailApm(guide, report, image) : null;
  return { ...sent, ...(resend ? { resend: resend.status } : {}) };
}

// ---------- Optional HTML email through Resend ----------

function headline(report) {
  const n = report.changes?.length ?? 0;
  if (report.status === "applied")
    return `The AI made a minor correction (${n === 1 ? "1 part" : `${n} parts`} of the guide) because the developer's screenshot proves it. Please check the change.`;
  const why = report.decision?.why ?? "it needs a person";
  if (report.check.verdict === "incorrect") return `Nothing was changed: ${why}. Please check it and update the step if the developer is right.`;
  return `Nothing was changed because ${why}. Please check the report and update the step${report.suggested?.length ? " (the AI's suggested change is below)" : ""}.`;
}

async function emailApm(guide, report, image) {
  const at = new Date().toISOString();
  if (!process.env.RESEND_API_KEY || !APM_EMAIL) return { status: "not configured", at };
  const site = SITE;
  const c = report.check;
  const h = (s) => String(s ?? "").replace(/[&<>"]/g, (x) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[x]);
  const changes = (report.changes?.length ? report.changes : report.suggested ?? [])
    .map((x) => `<tr><td style="vertical-align:top;padding:6px 12px 6px 0"><b>${h(x.label)}</b></td><td style="padding:6px 0"><div style="color:#8a1c1c"><s>${h(x.before)}</s></div><div style="color:#1f6b37;margin-top:4px">${h(x.after)}</div></td></tr>`)
    .join("");
  const html = `<p><b>${h(headline(report))}</b></p>
<p><b>Guide:</b> <a href="${site}/guide/${h(report.slug)}">${h(guide.app.name)}</a>${report.section ? ` (section: ${h(report.section)})` : ""}<br>
<b>Reported by:</b> ${h(report.name)}<br><b>When:</b> ${h(report.created)}<br><b>Report ID:</b> ${h(report.id)}</p>
<p><b>What the developer says is wrong</b><br>${h(report.what).replace(/\n/g, "<br>")}</p>
<p><b>Link they gave:</b> <a href="${h(report.link)}">${h(report.link)}</a>${c.page_read === false ? " (the AI could not read this page)" : ""}</p>
<p><b>AI verdict: ${h(c.verdict)}</b>; screenshot proves it: ${c.screenshot_proves ? "yes" : "no"}; minor fix: ${c.minor ? "yes" : "no"}<br>${h(c.reason)}${c.screenshot_shows ? `<br><b>Screenshot shows:</b> ${h(c.screenshot_shows)}` : ""}${c.guide_claim ? `<br><b>Guide said:</b> “${h(c.guide_claim)}”` : ""}${c.page_evidence ? `<br><b>Page says:</b> “${h(c.page_evidence)}”` : ""}</p>
${changes ? `<p><b>${report.status === "applied" ? "Changes made" : "Suggested change (not applied)"}</b> (old text struck through, new text below it)</p><table>${changes}</table>` : ""}
<p>${image ? "The developer's screenshot is attached." : "No screenshot was attached."}</p>
<p>Keep the change: <code>npm run reports -- ${h(report.slug)} ${h(report.id)} fixed "checked"</code><br>
Undo it: <code>npm run reports -- ${h(report.slug)} ${h(report.id)} rejected "reason"</code></p>`;
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: FROM_EMAIL,
        to: [APM_EMAIL],
        subject: `[${guide.app.name} guide] ${report.status === "applied" ? "AI updated the guide from a report" : "Report to check"} (AI: ${c.verdict})`,
        html,
        attachments: image ? [{ filename: `screenshot-${report.id}.${IMAGE_TYPES[image.type]}`, content: image.buf.toString("base64") }] : undefined,
      }),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return { status: `failed (HTTP ${res.status}: ${(await res.text()).slice(0, 200)})`, at };
    return { status: "sent", at };
  } catch (e) {
    return { status: `failed (${e.message})`, at };
  }
}

// ---------- Reading and closing ----------

/** Reports for one guide, newest first. */
export async function listReports(slug) {
  const rows = await listJson(`reports/${slug}/`);
  return rows.map(([, r]) => r).sort((a, b) => b.created.localeCompare(a.created));
}

/** What the public guide page shows: reports still in play, without the screenshot location. */
export async function publicReports(slug) {
  return (await listReports(slug))
    .filter((r) => r.status === "open" || r.status === "applied")
    .map(({ id, created, status, name, section, what, link, screenshot, check, changes, decision }) => ({
      id, created, status, name, section, what, link, has_screenshot: Boolean(screenshot), changed: changes?.length ?? 0,
      check: check && { verdict: check.verdict, reason: check.reason },
      why: decision?.why ?? "",
    }));
}

/**
 * The APM closes a report: "fixed" keeps any AI change, "rejected" also removes it
 * from the guide, "open" reopens it.
 */
export async function setStatus(slug, id, status, note = "") {
  const r = await readJson(`reports/${slug}/${id}`);
  if (!r) return null;
  if (status === "rejected" && r.changes?.length) await dropRevision(slug, id);
  if (status === "fixed" && r.changes?.length) await markReviewed(slug, id);
  const next = { ...r, status, resolved: new Date().toISOString(), resolution: note };
  await writeJson(`reports/${slug}/${id}`, next);
  return next;
}
