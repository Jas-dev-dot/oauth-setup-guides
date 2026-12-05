// Developer reports and the AI corrections they lead to.
//  - "Report a problem": a dialog that takes a name, what's wrong, a link and a
//    screenshot, sends it, and shows what the AI did with it.
//  - Corrected text on the page carries an "Updated" marker; clicking it shows
//    the earlier text and who reported the problem.
import { esc, fmt, toast } from "/common.js";

const MAX_SIDE = 1800; // screenshots are scaled down to this before upload
const NAME_KEY = "oauth-guides-reporter";

const host = (u) => { try { return new URL(u).host.replace(/^www\./, ""); } catch { return u; } };
const day = (iso) => (iso ?? "").slice(0, 10);

// ---------- Corrections shown in place ----------

/** path -> {change, rev} for the latest correction of each field. */
export function revIndex(g) {
  const out = {};
  for (const rev of g.revisions ?? []) for (const c of rev.changes) out[c.path] = { c, rev };
  return out;
}

const reviewNote = (rev) => (rev.reviewed ? "Checked by the APM." : "Not yet checked by the APM.");
const byLine = (rev) => `Updated by AI on ${esc(day(rev.date))} from a report by <b>${esc(rev.reporter)}</b>`;

export function revText(index, path, value) {
  const hit = index[path];
  if (!hit) return fmt(value);
  const { c, rev } = hit;
  return `<mark class="rev-new">${fmt(value)}</mark><span class="rev"><button type="button" class="rev-btn no-print" aria-expanded="false">Updated</button><span class="rev-old" hidden>
      <span class="rev-by">${byLine(rev)}. A minor fix, proven by the developer's screenshot. ${reviewNote(rev)}</span>
      <span class="rev-was"><span>Before</span><del>${fmt(c.before)}</del></span>
    </span></span>`;
}

export function setupRevisions() {
  document.getElementById("root").addEventListener("click", (e) => {
    const b = e.target.closest(".rev-btn");
    if (!b) return;
    const old = b.nextElementSibling;
    const open = old.hidden;
    old.hidden = !open;
    b.setAttribute("aria-expanded", String(open));
    b.textContent = open ? "Hide earlier text" : "Updated";
  });
}

// ---------- Reports and change history ----------

const STATUS = {
  applied: { label: "Guide updated by AI", cls: "ok" },
  correct: { label: "Likely right: sent to the APM", cls: "ok" },
  incorrect: { label: "Not supported: sent to the APM", cls: "no" },
  unclear: { label: "Couldn't confirm: sent to the APM", cls: "maybe" },
};
const statusOf = (r) => (r.status === "applied" ? STATUS.applied : STATUS[r.check?.verdict] ?? { label: "Waiting for review", cls: "maybe" });

/** A short line at the top of the guide when developers have reported something. */
export function reportNote(g) {
  const n = g.reports?.length ?? 0;
  const fixed = g.revisions?.length ?? 0;
  if (!n && !fixed) return "";
  const parts = [];
  if (fixed) parts.push(`<b>${fixed === 1 ? "1 correction" : `${fixed} corrections`}</b> made from developer reports`);
  const waiting = (g.reports ?? []).filter((r) => r.status !== "applied").length;
  if (waiting) parts.push(`<b>${waiting === 1 ? "1 report" : `${waiting} reports`}</b> waiting for the APM`);
  return `<a class="report-note no-print" href="#report"><span class="pulse" aria-hidden="true"></span><span>${parts.join("; ")}. Corrected text is marked “Updated”; click it to see the earlier version.</span></a>`;
}

export function reportsHtml(g) {
  const reports = g.reports ?? [];
  const revisions = [...(g.revisions ?? [])].reverse();
  let html = "";
  if (revisions.length) {
    html += `<h3>Changes made from reports</h3><ol class="history">${revisions.map((rev) => `
      <li>
        <div class="h-top"><span class="h-dot" aria-hidden="true"></span>${byLine(rev)}<span class="verdict-chip ${rev.reviewed ? "ok" : "maybe"}">${rev.reviewed ? "Checked by the APM" : "Awaiting APM review"}</span></div>
        ${rev.summary ? `<p class="h-why">${fmt(rev.summary)}</p>` : ""}
        <ul class="h-changes">${rev.changes.map((c) => `
          <li><span class="h-label">${esc(c.label)}</span>
            <details><summary>Show the change</summary>
              <div class="delta"><div class="was"><span>Before</span>${fmt(c.before)}</div><div class="now"><span>Now</span>${fmt(c.after)}</div></div>
            </details></li>`).join("")}</ul>
      </li>`).join("")}</ol>`;
  }
  const open = reports.filter((r) => r.status !== "applied");
  if (open.length) {
    html += `<h3>Reports waiting for the APM</h3><ul class="reports">${open.map((r) => {
      const s = statusOf(r);
      return `<li>
        <div class="r-top"><span class="verdict-chip ${s.cls}">${s.label}</span><span>${esc(r.name || "A developer")}</span><span class="date">${esc(day(r.created))}</span>${r.section ? `<span class="r-sec">${esc(r.section)}</span>` : ""}</div>
        <p class="r-what">${fmt(r.what)}</p>
        <div class="r-meta">Evidence: <a href="${esc(r.link)}" target="_blank" rel="nofollow ugc noopener">${esc(host(r.link))}</a>${r.has_screenshot ? " and a screenshot" : ""}</div>
        ${r.check?.reason ? `<p class="r-check"><b>AI check:</b> ${fmt(r.check.reason)}${r.why ? ` Not changed automatically because ${esc(r.why)}.` : ""}</p>` : ""}
      </li>`;
    }).join("")}</ul>`;
  }
  return html || `<p class="small muted reports-empty">No reports yet.</p>`;
}

// ---------- The dialog ----------

export function reportDialogHtml(g, sections) {
  const options = sections.filter(([id]) => id !== "report").map(([, label]) => `<option>${esc(label)}</option>`).join("");
  return `<dialog class="report-dialog" id="report-dialog" aria-labelledby="rd-title">
    <form method="dialog" class="rd-form" novalidate>
      <header class="rd-head">
        <div><h2 id="rd-title">Report a problem</h2><p>${esc(g.app.name)} guide</p></div>
        <button type="button" class="rd-x" data-close aria-label="Close">×</button>
      </header>
      <div class="rd-body">
        <p class="rd-lead">Tell us what doesn't match what you see at ${esc(g.app.name)}. An AI checks your screenshot and the page you link. If the screenshot proves it and the fix is minor, the AI corrects the guide straight away (the earlier text stays one click away). Anything else goes to the APM to review.</p>
        <div class="rd-row">
          <label class="fld"><span>Your name <i>required</i></span>
            <input name="name" maxlength="60" autocomplete="name" required placeholder="Shown next to the change"></label>
          <label class="fld"><span>Where in the guide</span>
            <select name="section"><option value="">Anywhere / not sure</option>${options}</select></label>
        </div>
        <label class="fld"><span>What's wrong <i>required</i></span>
          <textarea name="what" rows="4" maxlength="2000" required placeholder="For example: Step 3 says review takes about 5 days, but the console now says up to 4 weeks."></textarea></label>
        <label class="fld"><span>Link that shows it <i>required</i></span>
          <input name="link" type="url" inputmode="url" required placeholder="https://developers.example.com/docs/…"></label>
        <div class="fld"><span id="shot-l">Screenshot <i>needed for an automatic fix</i></span>
          <label class="drop" tabindex="0" aria-labelledby="shot-l">
            <input type="file" name="shot" accept="image/png,image/jpeg,image/webp" hidden>
            <span class="drop-empty"><b>Drop an image, paste it, or click to choose</b><small>Show the exact screen, label or message. PNG, JPEG or WebP; only the AI and the APM see it.</small></span>
            <span class="drop-full" hidden><img alt="Screenshot preview"><span class="drop-name"></span><button type="button" class="plain drop-rm">Remove</button></span>
          </label>
        </div>
        <input class="hp" name="website" tabindex="-1" autocomplete="off" aria-hidden="true">
        <p class="rd-err" role="alert"></p>
      </div>
      <footer class="rd-foot">
        <span class="rd-note">Your name, description and link are shown on this page.</span>
        <button type="button" class="plain" data-close>Cancel</button>
        <button type="submit" class="rd-send">Send report</button>
      </footer>
      <div class="rd-busy" hidden>
        <div class="scan" aria-hidden="true"><i></i></div>
        <p class="rd-busy-t" aria-live="polite">Saving your report…</p>
        <small>The AI is looking at your screenshot, reading the page you linked and comparing both with the guide. This can take up to a minute.</small>
      </div>
      <div class="rd-done" hidden></div>
    </form>
  </dialog>`;
}

// Read an image file and scale it down so the upload stays small.
async function shrink(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = fail; i.src = url; });
    const k = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * k);
    c.height = Math.round(img.naturalHeight * k);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.86);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function setupReports(g, slug) {
  const dlg = document.getElementById("report-dialog");
  const form = dlg.querySelector("form");
  const err = dlg.querySelector(".rd-err");
  const drop = dlg.querySelector(".drop");
  const fileInput = drop.querySelector("input");
  const busy = dlg.querySelector(".rd-busy");
  const done = dlg.querySelector(".rd-done");
  let shot = null;
  let changed = false;

  const showShot = (on) => {
    drop.querySelector(".drop-empty").hidden = on;
    drop.querySelector(".drop-full").hidden = !on;
  };
  const reset = () => {
    form.reset();
    shot = null;
    err.textContent = "";
    showShot(false);
    busy.hidden = done.hidden = true;
    form.classList.remove("is-busy", "is-done");
  };

  const open = (section = "") => {
    if (form.classList.contains("is-done")) reset();
    form.section.value = section;
    form.name.value ||= localStorage.getItem(NAME_KEY) ?? "";
    dlg.showModal();
    (form.name.value ? form.what : form.name).focus();
  };
  document.addEventListener("click", (e) => {
    const b = e.target.closest(".report-open");
    if (b) open(b.dataset.section || "");
  });
  const close = () => {
    dlg.close();
    if (changed) location.reload(); // show the corrected guide
  };
  dlg.querySelectorAll("[data-close]").forEach((b) => (b.onclick = close));
  dlg.addEventListener("click", (e) => { if (e.target === dlg && !form.classList.contains("is-busy")) close(); });
  dlg.addEventListener("cancel", (e) => { if (form.classList.contains("is-busy")) e.preventDefault(); });

  const take = async (file) => {
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) { err.textContent = "Use a PNG, JPEG or WebP image."; return; }
    err.textContent = "";
    shot = await shrink(file).catch(() => null);
    if (!shot) { err.textContent = "That image couldn't be read."; return; }
    drop.querySelector("img").src = shot;
    drop.querySelector(".drop-name").textContent = file.name || "Pasted image";
    showShot(true);
  };
  fileInput.onchange = () => take(fileInput.files[0]);
  drop.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput.click(); } });
  drop.querySelector(".drop-rm").onclick = (e) => {
    e.preventDefault();
    shot = null;
    fileInput.value = "";
    showShot(false);
  };
  ["dragenter", "dragover"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("over"); }));
  ["dragleave", "drop"].forEach((t) => drop.addEventListener(t, () => drop.classList.remove("over")));
  drop.addEventListener("drop", (e) => { e.preventDefault(); take(e.dataTransfer.files[0]); });
  dlg.addEventListener("paste", (e) => {
    const item = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith("image/"));
    if (item) { e.preventDefault(); take(item.getAsFile()); }
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    err.textContent = "";
    if (form.name.value.trim().length < 2) { err.textContent = "Add your name. It's shown next to any change your report makes."; form.name.focus(); return; }
    if (form.what.value.trim().length < 10) { err.textContent = "Describe what's wrong in at least a sentence."; form.what.focus(); return; }
    if (!/^https?:\/\/\S+\.\S+/.test(form.link.value.trim())) { err.textContent = "Add a link (starting with https://) to the page that shows the problem."; form.link.focus(); return; }
    localStorage.setItem(NAME_KEY, form.name.value.trim());

    form.classList.add("is-busy");
    busy.hidden = false;
    const t = busy.querySelector(".rd-busy-t");
    t.textContent = "Saving your report…";
    const steps = [
      [1500, "Looking at your screenshot and the page you linked…"],
      [10000, "Comparing them with the guide…"],
      [24000, "Deciding whether it's a minor fix it can make…"],
    ].map(([ms, text]) => setTimeout(() => (t.textContent = text), ms));
    try {
      const res = await fetch(`/api/reports/${slug}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: form.name.value, section: form.section.value, what: form.what.value,
          link: form.link.value.trim(), screenshot: shot, website: form.website.value,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "The report couldn't be sent.");
      busy.hidden = true;
      form.classList.replace("is-busy", "is-done");
      done.hidden = false;
      done.innerHTML = resultHtml(body);
      done.querySelector("[data-close]").onclick = close;
      changed = body.status === "applied";
      if (!changed) {
        g.reports = [{
          id: body.id, created: new Date().toISOString(), status: body.status, name: form.name.value.trim(), section: form.section.value,
          what: form.what.value.trim(), link: form.link.value.trim(), has_screenshot: Boolean(shot),
          check: body.check && { verdict: body.check.verdict, reason: body.check.reason },
        }, ...(g.reports ?? [])];
        document.getElementById("reports-list").innerHTML = reportsHtml(g);
        document.getElementById("report-note").innerHTML = reportNote(g);
      }
      toast(changed ? "Guide updated" : "Report sent");
    } catch (ex) {
      busy.hidden = true;
      form.classList.remove("is-busy");
      err.textContent = ex.message;
    } finally {
      steps.forEach(clearTimeout);
    }
  });
}

function resultHtml(body) {
  const c = body.check ?? { verdict: "unclear", reason: "" };
  const applied = body.status === "applied";
  const chip = applied ? STATUS.applied : STATUS[c.verdict] ?? STATUS.unclear;
  const mail = body.notified ? "The APM has been notified" : "The APM will see it in the review list";
  const why = body.decision?.why;
  const next = applied
    ? `Your screenshot proves it and the fix is minor, so the guide now says what you reported, marked “Updated” with your name. The earlier text is one click away. ${mail} and can adjust or undo it.`
    : `The guide wasn't changed automatically${why ? ` because ${esc(why)}` : ""}. ${mail} with your report, link, screenshot${body.suggested?.length ? " and the AI's suggested change" : ""}, and will update the step if you're right.`;
  const list = applied ? body.changes : body.suggested ?? [];
  return `<div class="verdict-chip big ${chip.cls}">${chip.label}</div>
    ${c.reason ? `<p class="rd-reason">${fmt(c.reason)}</p>` : ""}
    ${c.screenshot_shows ? `<p class="rd-q"><span>Your screenshot shows</span>${fmt(c.screenshot_shows)}</p>` : ""}
    ${list.length ? `<p class="rd-sub">${applied ? "Changed" : "Suggested to the APM"}</p><ul class="rd-changes">${list.map((x) => `
      <li><span class="h-label">${esc(x.label)}</span><div class="delta"><div class="was"><span>Before</span>${fmt(x.before)}</div><div class="now"><span>${applied ? "Now" : "Suggested"}</span>${fmt(x.after)}</div></div></li>`).join("")}</ul>` : ""}
    <p class="rd-next">${next}</p>
    <div class="rd-done-foot"><button type="button" data-close>${applied ? "See the updated guide" : "Done"}</button></div>`;
}
