import { esc, fmt, scale, shell, toast, ICON } from "/common.js";
import { railHtml, setupRail } from "/rail.js";
import { reportDialogHtml, reportsHtml, reportNote, setupReports, revIndex, revText, setupRevisions } from "/report.js";

const OWNER = { agent: "Agent", human: "You", wait: "Waiting" };
const EV_TEXT = { documented: "Documented", tested: "Tested", reported: "Reported", unverified: "Unverified" };
const root = document.getElementById("root");
const top = document.getElementById("top");
const slug = location.pathname.split("/").pop();

top.innerHTML = shell(`<nav class="crumbs" aria-label="Breadcrumb"><a href="/">Library</a></nav>`);

const who = (o) => `<span class="who ${esc(o)}">${OWNER[o] ?? esc(o)}</span>`;
const evidence = (list = []) =>
  `<span class="ev">${list
    .map((e) => {
      const title = [e.note, e.date && `Checked ${e.date}`].filter(Boolean).join(" · ");
      const text = EV_TEXT[e.label] ?? esc(e.label);
      return e.url
        ? `<a class="evl ${esc(e.label)}" href="${esc(e.url)}" target="_blank" rel="noopener" title="${esc(title || e.url)}">${text}${ICON.out}</a>`
        : `<span class="evl ${esc(e.label)}" title="${esc(title)}">${text}</span>`;
    })
    .join("")}</span>`;

function counts(g) {
  const c = { agent: 0, human: 0, wait: 0 };
  g.steps.forEach((s) => (c[s.owner] = (c[s.owner] ?? 0) + 1));
  return c;
}

function evidenceTally(g) {
  const t = { documented: 0, tested: 0, reported: 0, unverified: 0 };
  [...g.steps, ...g.requirements].forEach((x) => (x.evidence ?? []).forEach((e) => (t[e.label] = (t[e.label] ?? 0) + 1)));
  return t;
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Text that may carry an AI correction; set per guide in render().
let T = (path, value) => fmt(value);

function stepRow(st) {
  const p = `steps[${st.n - 1}]`;
  return `<tr>
    <td>${st.n}</td>
    <td data-l="Who">${who(st.owner)}</td>
    <td data-l="Step"><div class="step-title">${T(`${p}.title`, st.title)}</div><div>${T(`${p}.instruction`, st.instruction)}</div><div class="step-done"><b>Done when</b> ${T(`${p}.done_when`, st.done_when).replace(/^s*done when:?s*/i, "")}</div></td>
    <td class="time" data-l="Time">${T(`${p}.time`, st.time)}</td>
    <td data-l="Evidence">${evidence(st.evidence)}</td>
  </tr>`;
}

function render(g) {
  document.title = `${g.app.name} OAuth setup guide`;
  const REV = revIndex(g);
  T = (path, value) => revText(REV, path, value);
  const v = g.verdict;
  const c = counts(g);
  const total = c.agent + c.human + c.wait || 1;
  const t = evidenceTally(g);
  const stageName = Object.fromEntries(g.stages.map((s, i) => [s.id, `${i + 1}. ${s.name}`]));
  const managed = {
    yes: "Composio has a managed app for it",
    no: "Composio has no managed app; you need your own",
    unknown: "Not known whether Composio has a managed app",
  }[g.app.composio_managed_oauth];
  const ongoing = (s) => /ongoing|annual|re-?verif|renew/i.test(`${s.id} ${s.name}`);
  const lastFixed = g.stages.reduce((last, s, i) => (ongoing(s) ? last : i), 0);

  top.innerHTML = shell(`
    <nav class="crumbs" aria-label="Breadcrumb"><a href="/">Library</a><span class="sep">/</span><b>${esc(g.app.name)}</b></nav>
    <div class="actions">
      <button class="quiet" id="copy-link">Copy link</button>
      <button class="quiet" id="copy-md">Copy as Markdown</button>
      <button class="quiet" onclick="print()">Save as PDF</button>
      <button class="quiet report-open" data-section="">Report a problem</button>
    </div>`);

  g.reports ??= [];
  const sections = [
    ["summary", "Summary", `${v.difficulty}/5`],
    ["stages", "Stages", g.stages.length],
    ["need", "Your own app?", ""],
    ["reqs", "Requirements", g.requirements.length],
    ["steps", "Steps", g.steps.length],
    ["scopes", "Scopes", g.scopes.length],
    ["blockers", "Blockers", g.blockers.length],
    ...(g.agent_builder_notes.length ? [["agents", "Agent notes", g.agent_builder_notes.length]] : []),
    ["composio", "Composio", ""],
    ["evidence", "Sources", g.sources.length],
    ["report", "Reports", (g.reports.length + (g.revisions?.length ?? 0)) || ""],
  ];

  root.innerHTML = `
  ${staleNotice(g)}
  <div id="report-note">${reportNote(g)}</div>
  <div class="g-layout">
  ${railHtml(sections)}
  <div class="g-body">
  <header class="g-head" id="summary">
    <h1>${esc(g.app.name)}</h1>
    <p class="sub">Setting up and getting approval for your own OAuth app</p>
    <div class="meta">
      <span>For: <b>${fmt(g.use_case)}</b></span>
      <span>${esc(managed)}${g.app.composio_toolkit ? ` (toolkit <code>${esc(g.app.composio_toolkit)}</code>)` : ""}</span>
      <span>Checked <b>${esc(g.last_verified ?? "date unknown")}</b>${g.source === "generated" ? " by agent research" : ""}</span>
      ${g.freshness && g.freshness.status !== "affected" ? `<span>Sources rechecked <b>${esc(g.freshness.last_check)}</b>: nothing that changes this guide</span>` : ""}
    </div>
  </header>

  <section class="verdict" aria-label="Summary">
    <div>
      <div class="score"><span class="big">${v.difficulty}</span><span class="of">of 5</span>${scale(v.difficulty)}<span class="lbl">${esc(v.difficulty_label)}</span></div>
      <p class="why">${T("verdict.difficulty_reason", v.difficulty_reason)}</p>
      <p class="advice">${T("verdict.advice", v.advice)}</p>
    </div>
    <div>
      <dl class="facts">
        <dt>First connection</dt><dd>${T("verdict.time_to_first_connection", v.time_to_first_connection)}</dd>
        <dt>Full production</dt><dd>${T("verdict.time_to_production", v.time_to_production)}</dd>
        <dt>Your effort</dt><dd>${T("verdict.hands_on_effort", v.hands_on_effort)}</dd>
      </dl>
      <div class="blocker"><b>Biggest blocker</b>${T("verdict.biggest_blocker", v.biggest_blocker)}</div>
      <div class="split" aria-label="Who does the steps">
        <div class="bar">${["agent", "human", "wait"].filter((k) => c[k]).map((k) =>
          `<span style="flex:${c[k] / total};background:${k === "agent" ? "var(--agent)" : k === "human" ? "var(--human)" : "repeating-linear-gradient(135deg,var(--wait) 0 3px,var(--wait-wash) 3px 6px)"}"></span>`).join("")}</div>
        <div class="keys">${who("agent")} ${plural(c.agent, "step")} ${who("human")} ${plural(c.human, "step")} ${c.wait ? `${who("wait")} ${plural(c.wait, "review")}` : ""}</div>
      </div>
      <p class="conf">Confidence <b>${esc(v.confidence)}</b>, based on ${plural(t.documented, "documented claim")}, ${t.tested} tested, ${t.reported} reported and ${t.unverified} unverified.</p>
    </div>
  </section>

  <h2 id="stages">Stages to production</h2>
  <ol class="route">${g.stages.map((s, i) => `
    <li class="${ongoing(s) ? "ongoing" : i === lastFixed ? "end" : ""}">
      <div class="t">${T(`stages[${i}].name`, s.name)}</div>
      <div class="time">${T(`stages[${i}].time`, s.time)}</div>
      <div class="unlocks">${T(`stages[${i}].unlocks`, s.unlocks)}</div>
      ${s.restrictions.length ? `<ul>${s.restrictions.map((r, j) => `<li>${T(`stages[${i}].restrictions[${j}]`, r)}</li>`).join("")}</ul>` : ""}
    </li>`).join("")}</ol>

  ${g.alternatives.length ? `<h3>Other options</h3>
  <table class="stack"><thead><tr><th>Option</th><th>Difficulty</th><th>Note</th></tr></thead><tbody>${g.alternatives
    .map((a) => `<tr><td>${fmt(a.path)}</td><td data-l="Difficulty"><span class="diff">${scale(a.difficulty)}<span class="n">${a.difficulty} of 5</span></span></td><td data-l="Note">${fmt(a.note)}</td></tr>`).join("")}</tbody></table>` : ""}

  <h2 id="need">Do you need your own ${esc(g.app.name)} app?</h2>
  <div class="prose"><p>${T("need_own_app.summary", g.need_own_app.summary)}</p>
    <ul class="plain">${g.need_own_app.reasons.map((r, i) => `<li>${T(`need_own_app.reasons[${i}]`, r)}</li>`).join("")}</ul></div>

  <h2 id="reqs">Requirements</h2>
  <table class="stack"><thead><tr><th>Requirement</th><th>Needed by</th><th>Who</th><th>Evidence</th></tr></thead><tbody>
    ${g.requirements.map((r, i) => `<tr><td>${T(`requirements[${i}].item`, r.item)}</td><td class="small" data-l="Needed by">${esc(stageName[r.stage] ?? r.stage)}</td><td data-l="Who">${who(r.owner)}</td><td data-l="Evidence">${evidence(r.evidence)}</td></tr>`).join("")}
  </tbody></table>

  <h2 id="steps">Steps</h2>
  <table class="steps stack"><thead><tr><th>#</th><th>Who</th><th>Step</th><th>Time</th><th>Evidence</th></tr></thead><tbody>
    ${g.stages.map((s, si) => {
      const steps = g.steps.map((st, i) => ({ ...st, n: i + 1 })).filter((st) => st.stage === s.id);
      return steps.length ? `<tr class="stage-h"><td colspan="5">Stage ${si + 1}: ${esc(s.name)}</td></tr>` + steps.map(stepRow).join("") : "";
    }).join("")}
    ${g.steps.map((st, i) => ({ ...st, n: i + 1 })).filter((st) => !stageName[st.stage]).map(stepRow).join("")}
  </tbody></table>

  <h2 id="scopes">Scopes</h2>
  <table class="stack"><thead><tr><th>Scope</th><th>What the agent uses it for</th><th>Review risk</th><th>Note</th></tr></thead><tbody>
    ${g.scopes.map((s, i) => `<tr><td><code>${esc(s.scope)}</code></td><td data-l="Used for">${T(`scopes[${i}].purpose`, s.purpose)}</td><td data-l="Review risk"><span class="risk ${esc(s.review_risk.replace(" ", "-"))}">${esc(s.review_risk)}</span></td><td class="small" data-l="Note">${T(`scopes[${i}].note`, s.note ?? "")}</td></tr>`).join("")}
  </tbody></table>

  <h2 id="blockers">Blockers and fixes</h2>
  <table class="stack"><thead><tr><th>What you see</th><th>Cause</th><th>Fix</th><th>Who</th></tr></thead><tbody>
    ${g.blockers.map((b, i) => `<tr><td><b>${T(`blockers[${i}].symptom`, b.symptom)}</b></td><td data-l="Cause">${T(`blockers[${i}].cause`, b.cause)}</td><td data-l="Fix">${T(`blockers[${i}].fix`, b.fix)}</td><td data-l="Who">${who(b.owner)}</td></tr>`).join("")}
  </tbody></table>
  ${g.rejection_reasons.length ? `<h3>Why apps get rejected</h3><ul class="plain prose">${g.rejection_reasons.map((r, i) => `<li>${T(`rejection_reasons[${i}]`, r)}</li>`).join("")}</ul>` : ""}

  ${g.agent_builder_notes.length ? `<h2 id="agents">Notes for AI agent apps</h2><ul class="plain notes">${g.agent_builder_notes.map((n, i) => `<li>${T(`agent_builder_notes[${i}]`, n)}</li>`).join("")}</ul>` : ""}

  <h2 id="composio">Connect it to Composio</h2>
  <div class="prose">
    <p class="uri">Redirect URI to add at ${esc(g.app.name)}: <code>${esc(g.composio.redirect_uri)}</code><button class="plain no-print" id="copy-uri">Copy</button></p>
    <p>${T("composio.notes", g.composio.notes)}</p>
    <ol class="flow">
      <li>At dashboard.composio.dev, switch to <b>Platform</b> (a new account can open in “For You”) and open your project.</li>
      <li>Create an auth config for <code>${esc(g.app.composio_toolkit || "the toolkit")}</code>, choose OAuth 2.0, then <b>Your Own Credentials</b>.</li>
      <li>Paste the client ID and secret, and request the same scopes you enabled at ${esc(g.app.name)}.</li>
      <li>Click <b>Connect Account</b> on the new config and check that the account shows <b>Active</b>.</li>
      <li>Pass the <code>ac_…</code> ID when you create a session: <code>auth_configs={"${esc(g.app.composio_toolkit || "toolkit")}": "ac_…"}</code>.</li>
      <li>Users who connected through Composio's managed app have to reconnect once after you switch.</li>
    </ol>
  </div>

  <h2 id="evidence">Sources, tests and open questions</h2>
  <div class="cols">
    <div>
      <h3>Sources</h3>
      <ul class="plain sources small">${g.sources
        .map((s) => {
          const ch = g.freshness?.changes.find((c) => c.url === s.url && c.status !== "reported");
          const flag = ch ? ` <span class="src-flag">${ch.status === "gone" ? "No longer loads" : `Changed ${esc(ch.changed_at)}`}</span>` : "";
          return `<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.title)}</a>${s.read ? ` <span class="date">read ${esc(s.read)}</span>` : ""}${flag}</li>`;
        }).join("")}</ul>
    </div>
    <div>
      <h3>What was tested</h3>
      ${g.tested.length
        ? `<p class="small muted">${testedNote(g)}</p><ul class="plain tested small">${g.tested.map((x) => `<li>${x.by === "developer" ? '<span class="by">Real run.</span> ' : ""}${fmt(x.action)}: ${fmt(x.result)} ${x.date ? `<span class="date">${esc(x.date)}</span>` : ""}</li>`).join("")}</ul>`
        : '<p class="small muted">Nothing yet. This guide comes from documentation only.</p>'}
      <h3>Not yet confirmed</h3>
      <ul class="plain small">${g.unverified
        .map((u) => `<li>${fmt(u.claim)} <span class="muted">To confirm: ${fmt(u.how_to_confirm)}</span></li>`).join("") || '<li class="muted">Nothing listed.</li>'}</ul>
    </div>
  </div>

  <h2 id="report">Report a problem</h2>
  <div class="report-cta no-print">
    <p>Found something that doesn't match what the provider shows you? Send a link and a screenshot. If the screenshot proves it and the fix is minor, an AI corrects the guide straight away, keeping the earlier text one click away. Anything else goes to the APM, who is told about every report.</p>
    <button class="report-open" data-section="">Report a problem</button>
  </div>
  <div id="reports-list">${reportsHtml(g)}</div>
  </div>
  </div>
  ${reportDialogHtml(g, sections)}`;

  // A "Report" link on every section heading, preset to that section.
  for (const [id, label] of sections) {
    const h = document.getElementById(id);
    if (!h || h.tagName !== "H2" || id === "report") continue;
    h.insertAdjacentHTML("beforeend", ` <button class="h-report no-print report-open" data-section="${esc(label)}" aria-label="Report a problem in ${esc(label)}">Report</button>`);
  }
  setupRail();
  setupReports(g, slug);
  setupRevisions();

  document.getElementById("copy-link").onclick = () => navigator.clipboard.writeText(location.href).then(() => toast("Link copied"));
  document.getElementById("copy-md").onclick = () => navigator.clipboard.writeText(toMarkdown(g)).then(() => toast("Markdown copied"));
  document.getElementById("copy-uri").onclick = () => navigator.clipboard.writeText(g.composio.redirect_uri).then(() => toast("Redirect URI copied"));
  const regen = document.getElementById("regen");
  if (regen) regen.onclick = () => {
    const note = document.getElementById("regen-status");
    regen.disabled = true;
    regen.innerHTML = '<span class="spinner"></span> Researching…';
    note.textContent = "The agent is reading the current pages. This takes one to five minutes; the guide reloads when it's done.";
    const es = new EventSource(`/api/generate?app=${encodeURIComponent(g.app.name)}&force=1`);
    es.addEventListener("progress", (ev) => {
      const p = JSON.parse(ev.data);
      if (p.kind !== "result") note.textContent = p.text;
    });
    es.addEventListener("done", () => { es.close(); location.reload(); });
    es.addEventListener("error", (ev) => {
      es.close();
      regen.disabled = false;
      regen.textContent = "Try again";
      let msg = "Research stopped before it finished.";
      try { msg = JSON.parse(ev.data).message; } catch {}
      note.textContent = msg;
    });
  };
}

const STALE_DAYS = 90;

// The out-of-date warning sits above the title, so nobody reads a stale guide
// without seeing it first.
function staleNotice(g) {
  const f = g.freshness;
  const affected = f?.status === "affected";
  const ageDays = g.last_verified ? Math.floor((Date.now() - Date.parse(g.last_verified)) / 864e5) : 0;
  const old = ageDays > STALE_DAYS;
  if (!affected && !old) return "";

  const changes = affected ? f.changes.filter((c) => c.status === "gone" || c.affects !== false) : [];
  const list = changes.map((c) => `
    <li><a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(shortUrl(c.url))}</a>
      ${c.status === "gone" ? "no longer loads." : c.status === "reported" ? `was reported by a developer on ${esc(c.changed_at)}, and the AI check agreed.` : `changed on ${esc(c.changed_at)}.`}
      ${c.summary && c.status !== "gone" ? fmt(c.summary) : ""}
      ${c.claims?.length ? `<div class="claims">Affects: ${c.claims.map((x) => `“${fmt(x)}”`).join("; ")}</div>` : ""}
    </li>`).join("");

  const title = affected ? "This guide may be out of date" : `This guide was checked ${ageDays} days ago`;
  const lead = affected
    ? `${changes.some((c) => c.status === "reported") && changes.every((c) => c.status === "reported") ? "A developer reported a problem that the AI check confirmed." : `Pages this guide relies on have changed or stopped loading since it was written (found ${esc(f.last_check)}).`} Treat the details below as unconfirmed until the guide is researched again.`
    : "Provider rules change. Research it again before you plan a launch around these details.";
  const after = g.source === "library"
    ? "This guide was researched by hand. Researching again replaces it with a new agent-researched version."
    : f?.queued
      ? "It's queued to be researched again automatically within a day, or you can start it now."
      : "";

  return `<section class="stale" role="alert" aria-labelledby="stale-h">
    <div class="stale-body">
      <h2 id="stale-h">${title}</h2>
      <p>${lead}</p>
      ${list ? `<ul>${list}</ul>` : ""}
      ${after ? `<p class="after">${after}</p>` : ""}
      <p class="after" id="regen-status" aria-live="polite"></p>
    </div>
    <button id="regen" class="stale-btn">Research again</button>
  </section>`;
}

const shortUrl = (u) => {
  try { const x = new URL(u); return x.host.replace(/^www\./, "") + x.pathname.replace(/\/$/, ""); } catch { return u; }
};

function testedNote(g) {
  return g.tested.some((t) => t.by === "developer")
    ? "Items marked “Real run” were done for real with a developer’s accounts. The rest are checks the agent ran on its own, without an account."
    : "Checks the agent ran on its own, without an account. No OAuth app was created.";
}

function toMarkdown(g) {
  const v = g.verdict;
  const ev = (list = []) => list.map((e) => (e.url ? `[${e.label}](${e.url})` : e.label)).join(", ");
  const stageName = Object.fromEntries(g.stages.map((s, i) => [s.id, `${i + 1}. ${s.name}`]));
  const L = [];
  L.push(`# ${g.app.name}: OAuth app setup and approval`, "");
  L.push(`For: ${g.use_case}. Checked ${g.last_verified ?? "(date unknown)"}. Source: ${location.href}`, "");
  L.push(`| | |`, `|---|---|`);
  L.push(`| Difficulty | ${v.difficulty} of 5, ${v.difficulty_label}. ${v.difficulty_reason} |`);
  L.push(`| First connection | ${v.time_to_first_connection} |`, `| Full production | ${v.time_to_production} |`);
  L.push(`| Your effort | ${v.hands_on_effort} |`, `| Biggest blocker | ${v.biggest_blocker} |`, `| Confidence | ${v.confidence} |`, "");
  L.push(`> ${v.advice}`, "");
  L.push(`## Stages to production`, "");
  g.stages.forEach((s, i) => L.push(`${i + 1}. **${s.name}** (${s.time}). ${s.unlocks}${s.restrictions.length ? ` Restrictions: ${s.restrictions.join("; ")}.` : ""}`));
  L.push("", `## Requirements`, "");
  g.requirements.forEach((r) => L.push(`- [ ] ${r.item} (${stageName[r.stage] ?? r.stage}; ${OWNER[r.owner]}) ${ev(r.evidence)}`));
  L.push("", `## Steps`, "");
  g.steps.forEach((s, i) => L.push(`${i + 1}. **${s.title}** (${OWNER[s.owner]}, ${s.time}). ${s.instruction} Done when ${s.done_when} ${ev(s.evidence)}`));
  L.push("", `## Blockers and fixes`, "", `| What you see | Cause | Fix |`, `|---|---|---|`);
  g.blockers.forEach((b) => L.push(`| ${b.symptom} | ${b.cause} | ${b.fix} |`));
  if (g.agent_builder_notes.length) L.push("", `## Notes for AI agent apps`, "", ...g.agent_builder_notes.map((n) => `- ${n}`));
  L.push("", `## Composio`, "", `Redirect URI: \`${g.composio.redirect_uri}\`. ${g.composio.notes}`);
  L.push("", `## Sources`, "", ...g.sources.map((s) => `- [${s.title}](${s.url})${s.read ? ` (read ${s.read})` : ""}`));
  if (g.tested.length) L.push("", `## What was tested`, "", testedNote(g), "", ...g.tested.map((x) => `- ${x.by === "developer" ? "Real run. " : ""}${x.action}: ${x.result}${x.date ? ` (${x.date})` : ""}`));
  if (g.unverified.length) L.push("", `## Not yet confirmed`, "", ...g.unverified.map((u) => `- ${u.claim} (to confirm: ${u.how_to_confirm})`));
  return L.join("\n");
}

fetch(`/api/guides/${slug}`)
  .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
  .then(render)
  .catch(() => {
    document.title = "Guide not found";
    root.innerHTML = `<div class="notfound"><h1>No guide for “${esc(slug)}” yet</h1><p>Go back to the <a href="/">library</a> and type the app's name. An agent will research it and write the guide.</p></div>`;
  });
