# OAuth Setup Guides

**Live:** https://oauth-setup-guides-delta.vercel.app

A developer building an AI agent types an app's name and gets a guide to creating their own OAuth app with that provider and getting it approved: how hard it is, how long it takes (including waiting for review), what blocks approval, and which steps an agent can do versus which they must do themselves. If there's no guide yet, an agent researches the app live and writes one with its own shareable link.

**The library: five apps, one for each difficulty level.**

| App | Difficulty | Why it's in the demo |
|---|---|---|
| Linear | 1 of 5 | Self-serve: no review at all. Written by the research agent |
| GitHub | 2 of 5 | No review, but each customer's org owner must approve the app. Set up for real end to end (see below) |
| Figma | 3 of 5 | Private apps are self-serve; a public app needs Figma's review, which has no published timeline. Written by the research agent |
| Slack | 4 of 5 | Marketplace review, which you can only apply for once 10 workspaces are actively using your app |
| Gmail | 5 of 5 | Restricted scopes need Google's verification plus a yearly third-party security assessment |

Any app without a guide is researched live in one to five minutes. Try Asana: it isn't in the library yet, and its official pages are pre-listed, so it's quick.

## Key decisions

1. **Answer the launch question first.** A developer's real question is "can I ship, and when?", so every guide opens with a verdict: difficulty on a 1–5 scale tied to what the provider requires (self-serve → review → gated review → audited), *time to first connection* and *time to full production* kept apart, and the single biggest blocker. Details come after.
2. **Stages, not one timeline.** Most providers let you build in a test mode with limits, then lift them after review. Guides show the stages to production and what each one unlocks, so a developer can start building today while review runs.
3. **Say who does each step.** Every step is marked *Agent*, *You* or *Waiting* (on the provider), which answers "what can an agent do for me" step by step.
4. **Evidence on every claim, and no invented testing.** Each requirement and step is labelled *documented*, *reported*, *unverified* or *tested*, with a source link and date. The model only reads docs, so the server deletes any "tested" label it writes. "Tested" comes only from checks the server actually ran, or from a real setup run.
5. **Agents attempt what they can without an account.** After writing a guide, the server opens the provider's OAuth sign-in endpoint with a made-up app ID, the developer console, Composio's toolkit page and every cited source, then records what came back. This caught real problems (see below).
6. **Verified sources for speed and reliability.** Official OAuth and review pages for 20 common apps are pre-listed, so the agent starts with them already read. Guides then take 1–5 model requests instead of 5–15, which matters on free models.
7. **Built for Composio users.** Each guide covers whether Composio has a managed app (read from Composio's own toolkit page), the redirect URI to register, and the exact dashboard path to plug in your own credentials. That path was tested by hand, which is how we found it differs from the docs.
8. **Guides stay current.** A daily job fingerprints every cited page. When one changes, a model checks whether any claim is affected; if so, a warning and a **Research again** button appear above the guide's title. Developers can also report problems: an AI applies a fix itself only when it's minor and the reporter's screenshot proves it. Anything else goes to a person, and every report notifies them.
9. **Zero running cost.** Free OpenRouter models and Vercel's free tier, at the price of lower model quality and a daily request cap (see limitations).

## What was tested, learned and corrected

- **A real end-to-end setup (GitHub), done with a developer:** registered an OAuth app (about 1 minute), created a Composio auth config with our own credentials, and connected an account (status Active). Three differences from the docs, now in the guide:
  - GitHub's form labels the field "Redirect URL"; its docs call it "Authorization callback URL".
  - A new Composio account opens in "For You", not "Platform", where auth configs live. The guides now start from the right place.
  - The option is called "Your Own Credentials" in the dashboard. The Composio steps in every guide were rewritten to match.
- **Automatic checks on every guide, without an account:**
  - Google answers a made-up app ID with "invalid_client: The OAuth client was not found", which confirms the endpoint.
  - Airtable refused server requests (HTTP 403), so it was recorded as "could not be judged" rather than passed.
  - Zoom's cited rate-limits page returned 404, so the Zoom guide was flagged as possibly out of date and queued for re-research. (Airtable and Zoom were later cut when the library was trimmed to five apps.)
- **Change detection:** we changed a guide to claim a 5-day review and ran the check. It flagged the claim and quoted it. Early false alarms on Google's help pages were fixed by ignoring IDs, dates and formatting.
- **Could not verify:** any provider review or approval (none was submitted). Review times are the providers' official ceilings, not observed averages. Each guide lists its own open questions under "Not yet confirmed".

## Run it

Requires Node 20 or later.

```bash
npm install
npm start             # http://localhost:3000
```

The library works without keys. For live research, put a free OpenRouter key in `.env` (Tavily web search is optional):

```
OPENROUTER_API_KEY=sk-or-...
TAVILY_API_KEY=tvly-...        # optional
```

Optional, for the deployed site: `BLOB_READ_WRITE_TOKEN` (Vercel Blob, so generated guides and reports persist), `NTFY_TOPIC` and `REPORT_EMAIL_TO` (notifications to whoever reviews reports), `CRON_SECRET` (locks the scheduled jobs). Every setting, the scripts and a map of the code are in [docs/details.md](docs/details.md).

Deploy: `npx vercel deploy --prod`. `vercel.json` sets up the function and the two daily jobs.

## Limitations

- **Free-tier cap:** OpenRouter's free models allow 50 requests a day for the whole site, shared by live research, the daily source check and report checks. Adding $10 of OpenRouter credit raises the cap to 1,000.
- **Free models are weaker** than paid frontier models. Check a generated guide's sources before relying on it. An Anthropic provider is built in (`ANTHROPIC_API_KEY`) for better quality.
- **Testing stops where an account is needed.** Only GitHub was set up for real. Review and approval steps everywhere are backed by documentation.
- **Without a search key**, research for lesser-known apps depends on finding docs URLs, so it is weaker.
- **Open endpoints:** anyone can trigger research or send a report. Rate limits are per server instance, and screenshots are never shown publicly.
- **Five guides in the library** (three hand-researched, two written by the agent; any other app is researched live), not the 100 the full product would need.
