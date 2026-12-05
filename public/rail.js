// Side navigation for a guide: a sticky rail with one station per section.
// The track fills as you read, the current section lights up, and on narrow
// screens it turns into a sticky bar of chips across the top.
import { esc } from "/common.js";

export function railHtml(sections) {
  return `<aside class="rail no-print">
    <nav class="rail-card" aria-label="On this page">
      <div class="rail-head"><span>On this page</span><span class="rail-pct" aria-hidden="true">0%</span></div>
      <ol class="rail-list">
        ${sections.map(([id, label, count]) => `
          <li><a href="#${id}" data-id="${id}">
            <span class="dot" aria-hidden="true"></span>
            <span class="lbl">${esc(label)}</span>
            ${count !== "" && count !== undefined ? `<span class="ct">${esc(count)}</span>` : ""}
          </a></li>`).join("")}
      </ol>
      <button class="rail-report report-open" data-section="">
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2.5 13V1.8h8l-1.6 3 1.6 3h-8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>
        Report a problem
      </button>
      <div class="rail-meter" aria-hidden="true"><i></i></div>
      <div class="rail-keys" aria-hidden="true"><kbd>[</kbd><kbd>]</kbd> previous / next section</div>
    </nav>
  </aside>`;
}

let cleanup = () => {};

export function setupRail() {
  cleanup();
  const rail = document.querySelector(".rail");
  if (!rail) return;
  const list = rail.querySelector(".rail-list");
  const links = [...rail.querySelectorAll(".rail-list a")];
  const targets = links.map((a) => document.getElementById(a.dataset.id)).filter(Boolean);
  const pct = rail.querySelector(".rail-pct");
  const meter = rail.querySelector(".rail-meter i");
  let current = null;
  let frame = 0;

  const update = () => {
    frame = 0;
    const line = innerHeight * 0.28;
    let idx = 0;
    targets.forEach((t, i) => { if (t.getBoundingClientRect().top <= line) idx = i; });
    // At the very bottom, the last section is the current one even if its heading never reaches the line.
    const max = document.documentElement.scrollHeight - innerHeight;
    if (max > 0 && scrollY >= max - 4) idx = targets.length - 1;
    const read = max > 0 ? Math.min(1, scrollY / max) : 1;
    pct.textContent = `${Math.round(read * 100)}%`;
    meter.style.transform = `scaleX(${read})`;

    if (current === idx) return;
    current = idx;
    links.forEach((a, i) => {
      a.classList.toggle("on", i === idx);
      a.classList.toggle("past", i < idx);
      if (i === idx) a.setAttribute("aria-current", "location");
      else a.removeAttribute("aria-current");
    });
    const on = links[idx];
    // The lit part of the track runs from the first station to the current one.
    list.style.setProperty("--fill", `${on.offsetTop + on.offsetHeight / 2 - links[0].offsetTop - links[0].offsetHeight / 2}px`);
    // Horizontal (mobile) bar: keep the current chip in view.
    if (getComputedStyle(list).flexDirection === "row") {
      list.scrollTo({ left: on.offsetLeft - list.clientWidth / 2 + on.offsetWidth / 2, behavior: "smooth" });
    }
  };
  const onScroll = () => { if (!frame) frame = requestAnimationFrame(update); };

  const onClick = (e) => {
    const a = e.target.closest(".rail-list a");
    if (!a) return;
    e.preventDefault();
    const t = document.getElementById(a.dataset.id);
    t.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    history.replaceState(null, "", `#${a.dataset.id}`);
    t.setAttribute("tabindex", "-1");
    t.focus({ preventScroll: true });
  };

  // Keyboard: [ and ] step between sections when not typing in a field.
  const onKey = (e) => {
    if (e.target.closest("input, textarea, select, dialog") || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key !== "[" && e.key !== "]") return;
    const next = Math.max(0, Math.min(links.length - 1, (current ?? 0) + (e.key === "]" ? 1 : -1)));
    links[next].click();
  };

  addEventListener("scroll", onScroll, { passive: true });
  addEventListener("resize", onScroll);
  addEventListener("keydown", onKey);
  rail.addEventListener("click", onClick);
  cleanup = () => {
    removeEventListener("scroll", onScroll);
    removeEventListener("resize", onScroll);
    removeEventListener("keydown", onKey);
  };
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  update();
}
