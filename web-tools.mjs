// Web tools for providers without built-in search: an optional Tavily search
// (needs TAVILY_API_KEY) and a free page fetcher. URLs come from the model, so the fetcher refuses
// anything that resolves to a private, loopback or link-local address.

import dns from "node:dns/promises";
import net from "node:net";

const UA = "Mozilla/5.0 (compatible; oauth-setup-guides/0.1; research bot)";
const MAX_CHARS = 18000;

const decode = (s) =>
  s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));

const stripTags = (s) => decode(s.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();

/** True when a search backend is configured (TAVILY_API_KEY). */
export const searchAvailable = () => Boolean(process.env.TAVILY_API_KEY);

/** Search the web with Tavily (free tier: tavily.com). Returns [{title, url, snippet}]. */
export async function webSearch(query) {
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.TAVILY_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, max_results: 8 }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`search failed (HTTP ${res.status})`);
  const body = await res.json();
  return (body.results ?? []).map((r) => ({ title: r.title, url: r.url, snippet: String(r.content ?? "").slice(0, 400) }));
}

/** Read pages through Tavily Extract, which renders JavaScript and gets past some blocks. */
export async function extractUrls(urls) {
  const res = await fetch("https://api.tavily.com/extract", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.TAVILY_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ urls, extract_depth: "advanced" }),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw new Error(`extract failed (HTTP ${res.status})`);
  const body = await res.json();
  return (body.results ?? []).map((r) => ({ url: r.url, title: r.title ?? "", content: String(r.raw_content ?? "") }));
}

function isPrivate(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return isPrivate(v.slice(7));
  return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80");
}

async function assertPublic(url) {
  if (!/^https?:$/.test(url.protocol)) throw new Error("only http(s) URLs can be fetched");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  if (addrs.some((a) => isPrivate(a.address))) throw new Error("refusing to fetch a private network address");
}

function htmlToText(html) {
  const title = stripTags(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
  const body = html
    .replace(/<(script|style|noscript|svg|nav|footer|header|form)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article|br|table)>/gi, "\n")
    .replace(/<(br|hr)\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<h([1-6])[^>]*>/gi, (_, n) => "\n" + "#".repeat(Number(n)) + " ")
    .replace(/<[^>]+>/g, "");
  const text = decode(body).replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n\n").trim();
  return { title, text };
}

/** Fetch a public web page and return {url, title, content} as plain text. */
export async function fetchUrl(rawUrl) {
  let url = new URL(rawUrl);
  for (let hop = 0; hop < 4; hop++) {
    await assertPublic(url);
    const res = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "text/html,text/plain,text/markdown,application/json", "Accept-Language": "en-US,en;q=0.9" },
      redirect: "manual",
      signal: AbortSignal.timeout(20000),
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      url = new URL(res.headers.get("location"), url);
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const type = res.headers.get("content-type") ?? "";
    if (type.includes("pdf")) throw new Error("PDF pages are not supported; look for an HTML version");
    const raw = await res.text();
    const { title, text } = type.includes("html") ? htmlToText(raw) : { title: "", text: raw };
    const content = text.length > MAX_CHARS ? text.slice(0, MAX_CHARS) + "\n[…truncated]" : text;
    return { url: url.href, title, content };
  }
  throw new Error("too many redirects");
}
