// Anthropic provider: Claude researches an app with server-side web search
// and web fetch, then submits a guide through the submit_guide tool, whose
// input is validated against GUIDE_SCHEMA before it is accepted.

import Anthropic from "@anthropic-ai/sdk";
import { GUIDE_SCHEMA, validate } from "./schema.mjs";
import { SYSTEM, enforceHonesty } from "./prompt.mjs";
import { firstMessage } from "./sources.mjs";

const MODEL = process.env.GUIDE_MODEL || "claude-opus-5-5";
const EFFORT = process.env.GUIDE_EFFORT || "medium";
const MAX_TURNS = 8;



const tools = [
  { type: "web_search_20260209", name: "web_search", max_uses: 10 },
  { type: "web_fetch_20260209", name: "web_fetch", max_uses: 12 },
  {
    name: "submit_guide",
    description: "Submit the finished OAuth setup guide. Call once, after research is complete.",
    eager_input_streaming: true,
    input_schema: GUIDE_SCHEMA,
  },
];

const client = new Anthropic();

/**
 * Research `appQuery` and return a validated guide.
 * `onProgress({kind, text})` is called as the agent works.
 */
export async function generateGuide(appQuery, onProgress = () => {}, opts = {}) {
  const messages = [
    {
      role: "user",
      content: (await firstMessage(appQuery, onProgress, opts)).content,
    },
  ];

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const stream = client.beta.messages.stream({
      model: MODEL,
      max_tokens: 64000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: EFFORT },
      system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
      tools,
      messages,
    });

    stream.on("contentBlock", (block) => {
      if (block.type === "server_tool_use" && block.name === "web_search") {
        onProgress({ kind: "search", text: block.input?.query ?? "" });
      } else if (block.type === "server_tool_use" && block.name === "web_fetch") {
        onProgress({ kind: "fetch", text: block.input?.url ?? "" });
      } else if (block.type === "web_search_tool_result") {
        const n = Array.isArray(block.content) ? block.content.length : 0;
        onProgress({ kind: "result", text: n ? `${n} results` : "search failed" });
      } else if (block.type === "web_fetch_tool_result") {
        const ok = block.content?.type === "web_fetch_result";
        onProgress({ kind: "result", text: ok ? "page read" : "fetch failed" });
      } else if (block.type === "tool_use" && block.name === "submit_guide") {
        onProgress({ kind: "submit", text: "Guide drafted, checking it" });
      } else if (block.type === "text" && block.text.trim()) {
        onProgress({ kind: "note", text: block.text.trim().slice(0, 240) });
      }
    });
    stream.on("streamEvent", (event) => {
      if (event.type === "content_block_start" && event.content_block.type === "tool_use") {
        onProgress({ kind: "submit", text: "Writing the guide…" });
      }
    });

    const message = await stream.finalMessage();

    if (message.stop_reason === "refusal") throw new Error("The model declined this request.");
    if (message.stop_reason === "max_tokens") throw new Error("Guide was cut off (max_tokens).");

    messages.push({ role: "assistant", content: message.content });

    if (message.stop_reason === "pause_turn") continue;

    const submit = message.content.find((b) => b.type === "tool_use" && b.name === "submit_guide");
    if (!submit) {
      messages.push({ role: "user", content: "Research is enough. Call submit_guide now with the complete guide." });
      continue;
    }

    const errors = validate(submit.input);
    if (errors.length === 0) return enforceHonesty(submit.input);

    onProgress({ kind: "note", text: `Draft had ${errors.length} formatting problem${errors.length === 1 ? "" : "s"}; fixing them` });
    messages.push({
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: submit.id,
          is_error: true,
          content: `The guide failed validation. Fix these and call submit_guide again:\n${errors.slice(0, 30).join("\n")}`,
        },
      ],
    });
  }
  throw new Error(`No valid guide after ${MAX_TURNS} turns.`);
}
