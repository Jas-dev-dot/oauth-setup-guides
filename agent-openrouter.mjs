// OpenRouter provider: any OpenRouter model (free `:free` models by default)
// researches with our own free web tools (web-tools.mjs) through the
// OpenAI-compatible Chat Completions API, then calls submit_guide.

import { GUIDE_SCHEMA, validate } from "./schema.mjs";
import { SYSTEM, enforceHonesty } from "./prompt.mjs";
import { webSearch, fetchUrl, searchAvailable } from "./web-tools.mjs";
import { firstMessage } from "./sources.mjs";

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
const MODEL = process.env.OPENROUTER_MODEL || "nvidia/nemotron-3-ultra-550b-a55b:free";
// Fallbacks must stay `:free`, or a fallback would bill at the paid model's price.
const FALLBACKS = (process.env.OPENROUTER_FALLBACKS ?? "google/gemma-4-31b-it:free")
  .split(",").map((s) => s.trim()).filter(Boolean);
const MAX_TURNS = 20; // each turn is one request; free accounts get 50 requests/day
const LIMITS = { web_search: 10, fetch_url: 14 };
const CURATED_LIMITS = { web_search: 2, fetch_url: 3 }; // pages were preloaded

const SEARCH_TOOL_TEXT = `- web_search(query): web search results (title, url, snippet).
`;
const NO_SEARCH_TEXT = `
There is no search tool. Find pages by fetching URLs directly: start from the provider's developer portal or docs home (e.g. developers.<domain>, <domain>/developers, docs.<domain>), follow links you see in fetched pages, and try /llms.txt or /sitemap.xml on docs sites to discover page URLs. If a URL fails, try another likely one.
`;

function extraInstructions() {
  return `

## Tools in this environment
${searchAvailable() ? SEARCH_TOOL_TEXT : ""}- fetch_url(url): the text of a public web page (HTML or text; truncated to ~18k characters).
- submit_guide(guide fields): submit the finished guide. Its arguments must be valid JSON matching the schema.
${searchAvailable() ? "" : NO_SEARCH_TEXT}Call several tools in one turn when you can (e.g. fetch three docs pages at once): you have a limited number of turns.`;
}

const SEARCH_TOOL = {
  type: "function",
  function: {
    name: "web_search",
    description: "Search the web. Returns up to 8 results with title, url and snippet.",
    parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
};

const BASE_TOOLS = [
  {
    type: "function",
    function: {
      name: "fetch_url",
      description: "Fetch a public web page and return its text content.",
      parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
    },
  },
  {
    type: "function",
    function: {
      name: "submit_guide",
      description: "Submit the finished OAuth setup guide. Call once, after research is complete.",
      parameters: GUIDE_SCHEMA,
    },
  },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class OpenRouterError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function complete(messages, tools, onProgress) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
        "Content-Type": "application/json",
        "X-Title": "OAuth Setup Guides",
      },
      body: JSON.stringify({ model: MODEL, models: [MODEL, ...FALLBACKS], messages, tools, tool_choice: "auto" }),
      signal: AbortSignal.timeout(300000),
    });
    const body = await res.json().catch(() => ({}));
    const err = body.error ?? body.choices?.[0]?.error;
    const retryable = res.status === 429 || res.status === 502 || res.status === 503 || res.status === 408;
    if (retryable && attempt < 3) {
      const wait = Number(res.headers.get("retry-after")) * 1000 || 15000 * (attempt + 1);
      onProgress({ kind: "note", text: `The model service is busy; trying again in ${Math.round(wait / 1000)} seconds` });
      await sleep(wait);
      continue;
    }
    if (!res.ok || err) {
      const status = err?.code ?? res.status;
      let message = err?.message ?? `HTTP ${res.status}`;
      if (status === 401) message = "OpenRouter rejected the API key (401). Check OPENROUTER_API_KEY in .env.";
      if (status === 429) message = "OpenRouter rate limit reached. Free accounts get 20 requests/minute and 50/day; try again later.";
      if (status === 402) message = "OpenRouter says the account needs credits (402).";
      throw new OpenRouterError(status, message);
    }
    return body.choices[0].message;
  }
}

async function runTool(name, args, used, limits, onProgress) {
  if (used[name] >= limits[name]) return { error: `Limit of ${limits[name]} ${name} calls reached. Submit the guide with what you have.` };
  used[name]++;
  try {
    if (name === "web_search") {
      onProgress({ kind: "search", text: args.query });
      const results = await webSearch(String(args.query ?? ""));
      onProgress({ kind: "result", ref: args.query, text: `${results.length} results` });
      return results;
    }
    onProgress({ kind: "fetch", text: args.url });
    const page = await fetchUrl(String(args.url ?? ""));
    onProgress({ kind: "result", ref: args.url, text: "page read" });
    return page;
  } catch (e) {
    onProgress({ kind: "result", ref: args.url ?? args.query, text: "failed" });
    return { error: e.message };
  }
}

// Some models write the guide as text instead of calling the tool; accept it if it validates.
function guideFromText(text) {
  const m = text?.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const g = JSON.parse(m[0]);
    return validate(g).length === 0 ? g : null;
  } catch {
    return null;
  }
}

export async function generateGuide(appQuery, onProgress = () => {}, opts = {}) {
  if (!process.env.OPENROUTER_API_KEY) throw new Error("OPENROUTER_API_KEY is not set.");
  const first = await firstMessage(appQuery, onProgress, opts);
  const limits = first.curated ? CURATED_LIMITS : LIMITS;
  const messages = [
    { role: "system", content: SYSTEM + extraInstructions() },
    { role: "user", content: first.content },
  ];
  const tools = searchAvailable() ? [SEARCH_TOOL, ...BASE_TOOLS] : BASE_TOOLS;
  const used = { web_search: 0, fetch_url: 0 };
  onProgress({ kind: "note", text: `Using ${MODEL} through OpenRouter${searchAvailable() ? ", with Tavily for web search" : ", without web search"}` });

  let requests = 0;
  const finish = (guide) => {
    onProgress({ kind: "note", text: `Finished after ${requests} model request${requests === 1 ? "" : "s"}` });
    return enforceHonesty(guide);
  };
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const msg = await complete(messages, tools, onProgress);
    requests++;
    messages.push({ role: "assistant", content: msg.content ?? null, ...(msg.tool_calls?.length ? { tool_calls: msg.tool_calls } : {}) });

    const calls = msg.tool_calls ?? [];
    if (!calls.length) {
      const fromText = guideFromText(msg.content);
      if (fromText) return finish(fromText);
      if (msg.content?.trim()) onProgress({ kind: "note", text: msg.content.trim().slice(0, 240) });
      messages.push({ role: "user", content: "Research is enough. Call the submit_guide tool now with the complete guide." });
      continue;
    }

    const results = await Promise.all(
      calls.map(async (call) => {
        let args;
        try {
          args = JSON.parse(call.function.arguments || "{}");
        } catch {
          return { call, output: { error: "Arguments were not valid JSON. Send valid JSON." } };
        }
        if (call.function.name === "submit_guide") {
          onProgress({ kind: "submit", text: "Guide drafted, checking it" });
          const errors = validate(args);
          if (!errors.length) return { call, guide: args };
          onProgress({ kind: "note", text: `Draft had ${errors.length} formatting problem${errors.length === 1 ? "" : "s"}; fixing them` });
          return { call, output: { error: "The guide failed validation. Fix these and call submit_guide again.", problems: errors.slice(0, 30) } };
        }
        if (!tools.some((t) => t.function.name === call.function.name) || !(call.function.name in LIMITS)) return { call, output: { error: `Unknown tool ${call.function.name}` } };
        return { call, output: await runTool(call.function.name, args, used, limits, onProgress) };
      })
    );

    const done = results.find((r) => r.guide);
    if (done) return finish(done.guide);
    for (const r of results) {
      messages.push({ role: "tool", tool_call_id: r.call.id, content: JSON.stringify(r.output) });
    }
  }
  throw new Error(`No valid guide after ${MAX_TURNS} turns. Try again, or set OPENROUTER_MODEL to a stronger model.`);
}
