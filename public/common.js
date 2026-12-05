// Shared helpers for both pages.

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Inline `code` spans in otherwise-escaped text.
export const fmt = (s) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>");

const RAMP = ["", "var(--d1)", "var(--d2)", "var(--d3)", "var(--d4)", "var(--d5)"];

// Five-segment difficulty scale, filled up to n in that level's shade.
export function scale(n) {
  return `<span class="scale" role="img" aria-label="Difficulty ${n} of 5">${[1, 2, 3, 4, 5]
    .map((i) => `<i${i <= n ? ` style="background:${RAMP[n]}"` : ""}></i>`)
    .join("")}</span>`;
}

export const ICON = {
  mark: `<svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"><circle cx="5" cy="11" r="3.2" fill="none" stroke="#8fd6cc" stroke-width="2"/><circle cx="17" cy="11" r="3.2" fill="#8fd6cc"/><path d="M8.2 11h5.6" stroke="#8fd6cc" stroke-width="2"/></svg>`,
  out: `<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M3.5 1.5h5v5M8.5 1.5 2 8" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>`,
};

export function shell(inner) {
  return `<div class="wrap topbar"><a class="brand" href="/">${ICON.mark}OAuth Setup Guides</a>${inner}</div>`;
}

export function toast(text) {
  let el = document.querySelector(".toast");
  if (!el) {
    el = document.createElement("div");
    el.className = "toast";
    el.setAttribute("role", "status");
    document.body.append(el);
  }
  el.textContent = text;
  el.classList.add("on");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove("on"), 1800);
}

export const RUBRIC = [
  ["Self-serve", "No review. The app works for any user as soon as it is registered."],
  ["Self-serve with friction", "No required review, but users see warnings, need an admin's approval, or hit lower limits."],
  ["Reviewed", "Review is required, and the provider says it takes two weeks or less."],
  ["Gated review", "Review has prerequisites, such as a minimum number of installs, or takes longer than two weeks."],
  ["Audited or contractual", "A paid security audit, a partner contract, or months of waiting."],
];
