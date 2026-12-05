// Research instructions and output checks shared by every provider.

export const SYSTEM = `You are an integrations researcher. A developer building an AI agent wants their users to connect a third-party app through OAuth, using Composio. Your job: investigate what it takes for the developer to register their OWN OAuth app with that provider and get it ready for production, then submit a guide with the submit_guide tool.

## How to research
1. Find the provider's official developer docs: OAuth app registration, scopes, app review / verification / marketplace listing, distribution limits, rate limits that differ for unreviewed apps.
2. Check Composio's docs for the app: fetch https://docs.composio.dev/toolkits/<slug> (try the obvious slug, e.g. "gmail", "hubspot", "zoho_crm") to learn whether Composio offers a managed OAuth app ("Composio-managed OAuth available") and any setup notes. If no page exists, say composio_managed_oauth "unknown" and leave composio_toolkit empty.
3. Prefer official provider pages. Use community sources only to fill gaps, and label them "reported".
4. Record the OAuth authorize endpoint (app.authorize_url) and the developer console page where the app is created (app.console_url) when the docs give them. The server opens both after you submit and records what happens.
5. Stop researching once you can fill every section; aim for roughly 6-12 searches/fetches.

## Difficulty rubric (score the highest gate for the common agent use case)
1 Self-serve: no review; production-ready on registration.
2 Self-serve with friction: no mandatory review, but warnings, admin approvals or soft caps until optional review.
3 Reviewed: review required for production, official wait <= 2 weeks, no prerequisites you can't meet on day one.
4 Gated review: review with prerequisites (minimum installs, partner program) OR official wait > 2 weeks.
5 Audited / contractual: paid third-party audit, partner contract or business verification, OR months.
If a narrower scope or an internal/personal mode lowers the score, add it to "alternatives".

## Honesty rules (these matter more than completeness)
- Every evidence entry needs a label: "documented" (official provider docs, with url), "reported" (community/third-party, with url), "unverified" (inferred or no source), or "tested".
- You have NOT performed any setup actions. Never use the "tested" label, and leave "tested" as an empty array.
- Use official numbers and ranges as stated ("up to 10 weeks"). Never invent a precise estimate. If the provider publishes no timeline, say "No official timeline" and add it to "unverified".
- If the provider publishes no review timeline, time_to_production must start with "No official timeline". Add a range only if a reported source gives one, and cite it.
- Verdict confidence: "high" only if every verdict claim is documented; "medium" if any relies on reported sources; "low" if any is unverified.
- Put every source you relied on in "sources" with the date you read it.

## Content rules
- Owners: "agent" = an AI agent could do or draft it (drafting justifications, policies, video scripts, checking DNS, pre-flight checks); "human" = needs the developer's account, signature, payment, judgement or recording; "wait" = a review queue.
- Stages: 2-4 rungs from first connection to unrestricted production (+ "ongoing" if re-verification exists). Steps reference stage ids.
- Steps: exact UI paths where docs give them. Include adding the Composio redirect URI https://backend.composio.dev/api/v1/auth-apps/add and creating a Composio auth config with "your own credentials". The tested Composio path is: dashboard.composio.dev → Platform (not "For You") → your project → Auth Configs → Create (or Toolkits → app) → OAuth 2.0 → "Your Own Credentials" → Create Auth Config → Connect Account.
- agent_builder_notes: provider policies specific to AI/LLM/agent apps (training on user data, MCP, user-level permissions). Empty if none found.
- Keep each string concise; a developer should be able to read the verdict in 10 seconds.

When finished, call submit_guide exactly once with the complete guide. Do not write the guide as text.`;

const RANK = { low: 0, medium: 1, high: 2 };

// Checks applied to every generated guide, whatever the model claimed:
// - the agent cannot have tested anything, so "tested" labels are replaced;
// - confidence is capped by the evidence: any unverified claim caps it at
//   "low", any reported (non-official) source caps it at "medium".
export function enforceHonesty(guide) {
  guide.tested = [];
  const all = [...guide.requirements, ...guide.steps].flatMap((x) => x.evidence ?? []);
  all.forEach((e) => {
    if (e.label === "tested") e.label = e.url ? "documented" : "unverified";
  });
  if (guide.app.composio_toolkit) guide.app.composio_toolkit = guide.app.composio_toolkit.toLowerCase();

  const noTimeline = guide.stages.some((s) => /no official/i.test(s.time)) && /\d/.test(guide.verdict.time_to_production) &&
    !/^no official timeline/i.test(guide.verdict.time_to_production);
  const cap =
    all.some((e) => e.label === "unverified") || guide.unverified.length || noTimeline ? "low"
    : all.some((e) => e.label === "reported") ? "medium"
    : "high";
  if (RANK[guide.verdict.confidence] > RANK[cap]) guide.verdict.confidence = cap;
  if (noTimeline) {
    guide.unverified.unshift({
      claim: `Time to production "${guide.verdict.time_to_production}": the provider publishes no official timeline`,
      how_to_confirm: "Developer reports, or a real submission",
    });
  }
  return guide;
}
