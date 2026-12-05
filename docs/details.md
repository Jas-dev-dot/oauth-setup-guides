# Details

Reference for the features summarised in the [README](../README.md).

## Settings

When `OPENROUTER_API_KEY` is set, OpenRouter is used. Set `GUIDE_PROVIDER=anthropic` or `GUIDE_PROVIDER=openrouter` to choose explicitly.

Optional settings:
- `OPENROUTER_MODEL` (default `nvidia/nemotron-3-ultra-550b-a55b:free`)
- `OPENROUTER_FALLBACKS` (comma-separated, default `google/gemma-4-31b-it:free`). **Keep these `:free`, or a fallback is billed at that model's price.**
- `GUIDE_MODEL` / `GUIDE_EFFORT` for the Anthropic provider (defaults `claude-opus-5-5` / `medium`)
- `PORT` (default `3000`)

**OpenRouter free-tier limits:** 20 requests per minute, and 50 requests per day until the account has bought at least $10 of credits. Each research turn is one request. A guide for an app with verified links takes about 1–5 requests (Notion 1, Linear 2, Airtable 5); any other app takes about 5–15. The progress log shows the number used.

## Keeping the verified links current

Provider docs move. Three things handle that:
- **Cache expiry:** preloaded pages are reused for 7 days, then read again live.
- **Re-research reads fresh:** the Re-research button on a guide page skips the cache and reads every page live.
- **Broken links don't stop a guide:** if a verified page fails, the agent is told which one and why, and uses its few searches and fetches to find the current version.

To check every link yourself (this uses Tavily credits for pages that need extraction, and no OpenRouter requests):

```bash
npm run check-links           # all apps
npm run check-links -- zoom   # one or more apps
```

It reports each page as readable, **moved** (it redirects; still works, but update the address) or **failed** (gone, blocked or empty; fix it). It exits with code 1 if any page failed, so it can run on a schedule.

**Adding an app to the verified list:** add an entry to `data/sources.json` with 3–5 official pages (OAuth setup, scopes, review or verification, distribution limits) and its Composio toolkit slug. Then run `npm run check-links -- <slug>`.

## Developer reports and AI corrections

Every guide page has **Report a problem** (in the side rail, the top bar, on each section heading, and at the end of the page). A developer gives their name, what's wrong, a link that shows it, and optionally a screenshot (drop, paste or choose; scaled down in the browser before upload).

- **One model request** (`reports.mjs`) looks at the screenshot (with an image-capable free model: `nvidia/nemotron-3.5-super-vl:free`, then `google/gemma-4-31b-it:free`; override with `REPORT_VISION_MODELS`), reads the linked page and the guide's text, and returns a verdict, whether the screenshot proves the report, whether the fix is minor, and corrected text.
- **The AI changes the guide only when the screenshot proves it and the fix is minor.** The server checks "minor" too (`edits.mjs` `majorReason`): at most two fields, no headline facts (difficulty, timelines, biggest blocker, advice, stage names and times), and no rewrite much longer than the original.
- **Corrections are an overlay** (`edits/<slug>` in Blob), never a rewrite of the guide file. Corrected text is highlighted with an **Updated** marker; clicking it shows the earlier text, the date, and the name of the developer who reported it. The end of the page lists every change with a before/after view.
- **Everything else goes to the APM** (no screenshot, a screenshot that doesn't show it, a larger change, or a report the evidence contradicts). The guide stays as it is, and the email includes the AI's suggested change.
- **The APM is notified about every report, with no account or key** (`notify.mjs`): a push notification through [ntfy.sh](https://ntfy.sh) (open the channel link in a browser, or subscribe in the free ntfy app) and an email copy through [FormSubmit](https://formsubmit.co). FormSubmit sends one "Activate Form" email first; after that click, every report arrives by email. Both carry the verdict, every change or suggested change, the link and the commands to keep or undo it; the screenshot follows as a push attachment. New research also sends a push (no email). Optional: `RESEND_API_KEY` adds a fuller HTML email with the screenshot attached. Notifications need `NTFY_TOPIC` (a long random channel name) and, for the email copy, `REPORT_EMAIL_TO`; without them nothing is sent.
- **APM review:** `npm run reports` lists open reports and saves screenshots to `data/reports-download/`. `npm run reports -- <slug> <id> fixed "note"` keeps a correction (the page then says the APM checked it); `rejected` removes it from the guide.
- A full re-research of the guide replaces corrections and closes the reports behind them.
- Limits: 5 reports an hour per connection (per server instance), 100 open reports per guide, a hidden field that catches simple bots, screenshots up to 3 MB and never shown publicly.

## Spotting guides that went out of date

Providers change their rules, so every guide keeps a fingerprint of each page it cites (`freshness.mjs`; stored in Blob under `freshness/<slug>`, or `data/freshness/` locally).

- **Daily source check** (`/api/cron/freshness`, 06:00 UTC): reloads every cited page and compares its main text with the fingerprint. Menus, dates, copyright lines, long ID numbers and formatting are ignored, so a page re-rendering doesn't count as a change.
- **Only a changed page costs a model request:** the model sees just the changed lines and the guide's claims, and says whether any claim is now wrong. Changes that don't matter become the new baseline and are never checked again. At most 8 model requests a day, out of the free tier's 50.
- **A page that no longer loads** is flagged straight away.
- **What readers see:** a guide with an affecting change shows a warning above its title, naming the page, what changed and which claims it affects, with a **Research again** button. The library marks it "May be out of date". Guides checked more than 90 days ago get the same warning.
- **Daily refresh** (`/api/cron/refresh`, 07:00 UTC, an hour after the check): re-researches one queued agent-written guide a day, then takes a fresh fingerprint. Hand-researched guides are never replaced automatically; their warning offers **Research again**, which replaces them with an agent-researched version.
- Both jobs are safe to call by hand: the source check runs at most once every 20 hours, and the refresh does nothing when the queue is empty. Set `CRON_SECRET` in Vercel to make them callable only by Vercel's scheduler.
- Command line: `npm run freshness` (check), `npm run freshness -- zoom` (one guide), `npm run freshness -- --baseline zoom` (accept today's pages as the new baseline).

## Code map

| File | What it does |
|---|---|
| `schema.mjs` | The guide schema and a validator. Library guides, the agent's output and the page renderer all use it. |
| `prompt.mjs` | The research instructions, difficulty rubric and honesty rules, shared by both providers. |
| `agent-openrouter.mjs` | Chat Completions loop with our own tools: `fetch_url`, `web_search` (only when a Tavily key is set) and `submit_guide`. It retries 429/502/503 errors and caps the number of calls to each tool. |
| `agent-anthropic.mjs` | A streaming Messages API loop using Anthropic's server-side `web_search` and `web_fetch`. |
| `sources.mjs` | Matches a request to `data/sources.json`, preloads those pages (plain fetch first, then Tavily Extract for pages that are blocked or need JavaScript), and caches them in `data/cache/` for 7 days. With preloaded pages the agent may make at most 2 searches and 3 extra fetches. |
| `freshness.mjs` | Source fingerprints, the daily change check, the model check for changed pages, and the re-research queue. |
| `reports.mjs` | Developer reports: validation, the AI check and correction, the APM email. |
| `notify.mjs` | Notifications without an account: ntfy.sh push and a FormSubmit email copy. |
| `edits.mjs` | AI corrections stored as an overlay with the text before and after; applied whenever a guide is read. |
| `probes.mjs` | Setup checks run after every generation: OAuth sign-in endpoint with a made-up app ID, developer console page, Composio toolkit page, cited sources. Results go into the guide's `tested` list. `npm run probe` runs them on saved guides. |
| `scripts/check-links.mjs` | Reads every verified link fresh and reports pages that failed or moved. |
| `web-tools.mjs` | Tavily search and a page fetcher. The fetcher refuses private or loopback addresses and converts HTML to text. |
| `server.mjs` | Plain Node HTTP server. `/api/generate` streams the agent's progress (searches, pages read) to the browser as Server-Sent Events. |
| `public/` | Static pages. The guide page renders the JSON, and has buttons for Copy as Markdown, Save PDF, and Re-research. |

Both providers end the same way: the guide arrives through `submit_guide` and is checked against the schema. Invalid guides go back to the model with the list of errors.

## Honesty guarantees
- Every requirement and step carries an evidence label: `documented`, `reported`, `unverified` or `tested`, with a source link and the date it was checked.
- The model only reads documentation; it never creates accounts or apps. The server therefore removes any `tested` label it emits.
- After the model submits, the server runs its own setup checks (`probes.mjs`) and fills the guide's "What was tested" list with what actually came back. No account is needed for them:
  - opens the provider's OAuth sign-in endpoint with a made-up app ID and Composio's redirect URI, and records the answer (for example Google: "invalid_client: The OAuth client was not found"; GitHub: sends you to sign in first);
  - opens the developer console page where the OAuth app is created;
  - reads Composio's toolkit page for its auth schemes and whether Composio manages an OAuth app, and corrects the guide if it disagrees;
  - opens every cited source; a broken one is added to "Unverified".
- Endpoint addresses come from `data/oauth-endpoints.json` for known apps, or from the guide itself (`app.authorize_url`, `app.console_url`) for new ones. `npm run probe` re-runs the checks on the saved guides.
- Verdict confidence is `high` only when every claim in the verdict is documented.
