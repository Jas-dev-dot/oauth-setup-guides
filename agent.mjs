// Picks the research provider. GUIDE_PROVIDER=openrouter|anthropic overrides;
// otherwise OpenRouter is used when OPENROUTER_API_KEY is set.

export const PROVIDER =
  process.env.GUIDE_PROVIDER || (process.env.OPENROUTER_API_KEY ? "openrouter" : "anthropic");

export async function generateGuide(appQuery, onProgress, opts = {}) {
  const mod = PROVIDER === "openrouter" ? await import("./agent-openrouter.mjs") : await import("./agent-anthropic.mjs");
  return mod.generateGuide(appQuery, onProgress, opts);
}
