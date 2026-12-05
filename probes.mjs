// Setup checks the agent runs itself, with no account: each one makes a real
// request and records what came back, so a guide's "tested" list holds only
// things that were observed, never claims from the model.
//
//   1. Sign-in endpoint: open the provider's OAuth authorize URL with a made-up
//      app ID and Composio's redirect URI, and record how the provider answers.
//   2. Developer console: open the page where the OAuth app is created.
//   3. Composio toolkit page: read which auth schemes Composio offers and
//      whether it manages an OAuth app; correct the guide if it disagrees.
//   4. Sources: check every cited page still loads.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const ENDPOINTS = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "oauth-endpoints.json"), "utf8"));
const REDIRECT_URI = "https://backend.composio.dev/api/v1/auth-apps/add";
const FAKE_CLIENT = "composio-probe-not-a-real-client";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const SIGN_IN = /(^|\/)(log-?in|sign-?in|sign_in|signin|identifier)(\/|$|\?)|\/login|\/signin/i;

async function get(url) {
  try {
    const res = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(12000),
      headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9", Accept: "text/html,application/json;q=0.9,*/*;q=0.8" },
    });
    const body = (await res.text()).slice(0, 8_000_000);
    return { status: res.status, finalUrl: res.url, redirected: res.redirected, body };
  } catch (err) {
    return { status: 0, finalUrl: url, redirected: false, body: "", error: err.name === "TimeoutError" ? "timed out" : err.message };
  }
}

const short = (u) => {
  try {
    const x = new URL(u);
    return (x.host + x.pathname).replace(/\/$/, "");
  } catch {
    return u;
  }
};

// Readable text the provider gave about the made-up app ID, if any.
function errorText(r) {
  try {
    const q = new URL(r.finalUrl).searchParams;
    const parts = [q.get("error"), q.get("error_description")].filter(Boolean);
    if (parts.length) return parts.join(": ");
    const auth = q.get("authError"); // Google packs the error into base64
    if (auth) {
      const text = Buffer.from(auth, "base64").toString("latin1").match(/[ -~]{6,}/g);
      if (text) return text.filter((s) => !/^https?:/.test(s)).map((s) => s.replace(/^[^A-Za-z0-9]+/, "")).slice(0, 2).join(": ").replace(/[.\s]+$/, "");
    }
  } catch {}
  const m =
    r.body.match(/"errorMessage"\s*:\s*"([^"]{3,120})"/) ||
    r.body.match(/"error_description"\s*:\s*"([^"]{3,120})"/) ||
    r.body.match(/(invalid[_ ]client(?:[_ ]id)?[^"<\\]{0,80})/i) ||
    r.body.match(/(client[_ ]id[^"<\\]{0,20}(?:is )?(?:invalid|not (?:valid|found))[^"<\\]{0,40})/i);
  return m ? m[1].replace(/[.\s]+$/, "").trim() : "";
}

async function probeAuthorize(url) {
  const u = new URL(url);
  u.searchParams.set("client_id", FAKE_CLIENT);
  u.searchParams.set("redirect_uri", REDIRECT_URI);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("state", "probe");
  if (u.host === "accounts.google.com") u.searchParams.set("scope", "openid"); // Google rejects a missing scope before it looks at the app ID
  const r = await get(u.toString());
  const action = `Opened the OAuth sign-in endpoint ${short(url)} with a made-up app ID`;
  if (!r.status) return { action, result: `No answer (${r.error})`, problem: true };
  const err = errorText(r);
  const where = short(r.finalUrl);
  let result;
  if ([401, 403, 429].includes(r.status) && !err)
    result = `HTTP ${r.status}; refused the automated request (often a block on server traffic), so the endpoint could not be judged`;
  else if (r.status >= 400 && !err) result = `HTTP ${r.status}`;
  else if (err) result = `HTTP ${r.status}; the provider rejected it: "${err}"`;
  else if (SIGN_IN.test(new URL(r.finalUrl).pathname)) result = `HTTP ${r.status}; sent the visitor to sign in first (${where}). The app ID is checked after sign-in.`;
  else result = `HTTP ${r.status}; served a page at ${where}. It checks the app ID in the browser, so the made-up ID could not be judged here.`;
  return { action, result, problem: r.status >= 400 && r.status !== 401 && r.status !== 403 && !err };
}

async function probeConsole(url) {
  const r = await get(url);
  const action = `Opened the developer console page ${short(url)}`;
  if (!r.status) return { action, result: `No answer (${r.error})` };
  if (SIGN_IN.test(new URL(r.finalUrl).pathname) || /[?&](continue|return_to|redirect_url|cont)=/.test(r.finalUrl))
    return { action, result: `HTTP ${r.status}; asks for sign-in (${short(r.finalUrl)}), as expected without an account` };
  if (r.status === 401 || r.status === 403) return { action, result: `HTTP ${r.status}; refuses visitors who aren't signed in` };
  return { action, result: `HTTP ${r.status}; the page loads (${short(r.finalUrl)})` };
}

function schemes(body, key) {
  const m = body.match(new RegExp(`${key}\\\\?"\\s*:\\s*\\[([^\\]]*)\\]`));
  return m ? [...m[1].matchAll(/[A-Z0-9_]{3,}/g)].map((x) => x[0]) : null;
}

async function probeComposio(guide, slug) {
  const tried = [...new Set([guide.app.composio_toolkit, slug].filter(Boolean))];
  for (const toolkit of tried) {
    const url = `https://docs.composio.dev/toolkits/${toolkit}`;
    const r = await get(url);
    if (r.status !== 200) continue;
    const auth = schemes(r.body, "authSchemes");
    const managed = schemes(r.body, "composioManagedAuthSchemes");
    const changes = [];
    let verdict = "unknown";
    if (managed?.includes("OAUTH2") || /Composio-managed OAuth available/i.test(r.body)) verdict = "yes";
    else if (auth?.includes("OAUTH2") && managed) verdict = "no";
    if (verdict !== "unknown" && guide.app.composio_managed_oauth !== verdict) {
      changes.push(`managed OAuth "${guide.app.composio_managed_oauth}" → "${verdict}"`);
      guide.app.composio_managed_oauth = verdict;
    }
    if (guide.app.composio_toolkit !== toolkit) {
      changes.push(`toolkit "${guide.app.composio_toolkit || "none"}" → "${toolkit}"`);
      guide.app.composio_toolkit = toolkit;
    }
    const uri = r.body.includes(REDIRECT_URI) ? `; it lists the redirect URI ${REDIRECT_URI}` : "";
    return {
      action: `Read Composio's toolkit page ${short(url)}`,
      result:
        `Auth schemes: ${auth?.join(", ") || "not listed"}; Composio-managed: ${managed?.join(", ") || "none"}${uri}` +
        (changes.length ? `. Guide corrected: ${changes.join("; ")}.` : "."),
    };
  }
  if (guide.app.composio_managed_oauth === "yes") {
    guide.app.composio_managed_oauth = "unknown";
    return { action: `Looked for a Composio toolkit page (${tried.join(", ")})`, result: `Not found (HTTP 404). Guide's "Composio-managed: yes" changed to "unknown".` };
  }
  return { action: `Looked for a Composio toolkit page (${tried.join(", ")})`, result: "Not found (HTTP 404)" };
}

async function probeSources(guide) {
  const urls = [...new Set(guide.sources.map((s) => s.url).filter((u) => /^https?:/.test(u)))].slice(0, 20);
  const results = await Promise.all(urls.map(async (url) => ({ url, r: await get(url) })));
  const ok = results.filter(({ r }) => r.status >= 200 && r.status < 400);
  const blocked = results.filter(({ r }) => [401, 403, 429].includes(r.status));
  const broken = results.filter((x) => !ok.includes(x) && !blocked.includes(x));
  let result = `${ok.length} of ${urls.length} load`;
  if (blocked.length) result += `; ${blocked.length} refused the automated check (${blocked.map(({ url, r }) => `${short(url)} HTTP ${r.status}`).join(", ")})`;
  if (broken.length) result += `; ${broken.length} broken (${broken.map(({ url, r }) => `${short(url)} ${r.status ? `HTTP ${r.status}` : r.error}`).join(", ")})`;
  return { action: `Opened the ${urls.length} cited sources`, result, broken };
}

// Runs every check on a guide, in place. Replaces guide.tested and appends to
// guide.unverified what the checks could not confirm.
export async function runProbes(guide, slug, onProgress = () => {}) {
  const date = new Date().toISOString().slice(0, 10);
  const known = ENDPOINTS[slug] ?? {};
  const authorize = known.authorize || guide.app.authorize_url;
  const consoleUrl = known.console || guide.app.console_url;
  onProgress({ kind: "note", text: "Checking the sign-in address, developer console, Composio page and sources" });

  const [auth, con, composio, sources] = await Promise.all([
    authorize ? probeAuthorize(authorize) : null,
    consoleUrl ? probeConsole(consoleUrl) : null,
    probeComposio(guide, slug),
    probeSources(guide),
  ]);

  // Keep results from real setup runs done with a developer; replace only the automatic checks.
  const manual = (guide.tested ?? []).filter((t) => t.by === "developer");
  guide.tested = [...manual, ...[auth, con, composio, sources].filter(Boolean).map(({ action, result }) => ({ action, result, date }))];
  if (!authorize) guide.tested.unshift({ action: "OAuth sign-in endpoint", result: "Not checked: the research found no authorize URL", date });

  guide.unverified = guide.unverified.filter((u) => !u.from_probe);
  if (auth?.problem)
    guide.unverified.push({ claim: `The sign-in endpoint ${short(authorize)} did not answer as expected (${auth.result})`, how_to_confirm: "Check the provider's OAuth docs for the current authorize URL", from_probe: true });
  for (const { url, r } of sources.broken)
    guide.unverified.push({ claim: `Source ${short(url)} returned ${r.status ? `HTTP ${r.status}` : r.error} on ${date}`, how_to_confirm: "Find the page's current address and re-check the claims that cite it", from_probe: true });

  guide.tested.forEach((t) => onProgress({ kind: "test", text: `${t.action} → ${t.result}` }));
  return guide;
}
