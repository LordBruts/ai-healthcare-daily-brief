# Daily AI × Healthcare Career Brief

**Workflow ID:** `2XWwMmBp2ryyLpHS` · **Instance:** `http://localhost:5678` · **Status:** inactive
**Built:** 2026-08-07 · **Restructured for speed:** 2026-08-08 · **Rebuilt as RSS pipeline:** 2026-08-08
**First verified end-to-end send:** 2026-12-18 (execution 843) · **Timeout:** 600 s

Every morning at 09:00 Africa/Lagos, gather the last 72 hours of AI-in-healthcare developments —
weighted toward AI *automation*, with radiology as the home discipline — then render them as an
email-safe HTML newsletter and mail it to one inbox.

The reader is a radiographer moving into AI engineering who publishes content in that niche, so
every item carries a *"Why this matters to you"* line and a *"Content angle"* hook. The brief is a
content-sourcing tool, not just a news digest.

## Files

| File | What it is |
|---|---|
| `workflow.json` | Export, importable via n8n *Import from File*. Carries **no** `credentials` blocks — reattach after import. The recipient is the placeholder `YOUR_EMAIL@example.com`. |
| `build-workflow.js` | Generates the export. Run `node build-workflow.js`. Exists because the two system prompts are 12k characters of prose that is unmaintainable inside a JSON blob. |
| `config.example.json` | Template for `config.local.json`. |
| `README.md` | This file. |

### Setting the recipient

The brief is addressed to one person, and that address is the only thing that changes between
installs:

```sh
cp config.example.json config.local.json   # then set "recipient"
node build-workflow.js                     # writes workflow.local.json
```

With a `config.local.json` present the build writes **`workflow.local.json`**, which is gitignored,
and leaves the committed `workflow.json` on the placeholder. That is deliberate: a regenerated
build cannot quietly stage a real inbox. Import whichever file you built, or just edit the two
Gmail nodes in the n8n UI after importing.

**The n8n instance is the source of truth.** When it and these files disagree, the instance wins.
`build-workflow.js` is a convenience for regenerating from scratch, not a second authority.

## Flow

```
[Every morning 9AM Lagos]      Schedule Trigger 1.3
        |
[Feed list]                    Set 3.5, raw JSON -> { feeds: [15 objects] }
        |
[Split out feeds]              SplitOut 1                        1 item -> 15
        |
[Read feed]                    RSS Read 1.2, url = {{ $json.url }}
        |                      onError: continueRegularOutput    -> ~1200 items
        |
[Fresh: last 72h]              Filter 2.3, age in hours < 72     -> ~60 items
        |
[Normalize item]               Set 3.5 -> title, link, source, published, snippet
        |
[Drop stories already sent]    RemoveDuplicates 2, cross-execution, key = link
        |
[Newest first]                 Sort 1, published descending
        |
[Cap volume]                   Limit 1, maxItems 120
        |
[Bundle for curator]           Aggregate 1, aggregateAllItemData -> 1 item, $json.data
        |                      alwaysOutputData: true
        v
[Curate sections]  <--ai_languageModel-- [OpenRouter - Curator Model]
  Basic LLM Chain 1.9                     ~deepseek/deepseek-v4-flash-latest
        |  main[1] = error ------------------------+
        v                                          |
[Newsletter Writer]  <--ai_languageModel-- [OpenRouter - Writer Model]
  Basic LLM Chain 1.9                              |
        |  main[1] = error ------------------------+
        v                                          v
[Send Newsletter (Gmail)]              [Alert: run failed (Gmail)]
```

16 nodes, **2 model calls per run**.

> **Live models differ from the diagram (checked 2026-12-18).** The instance now runs the curator
> on `deepseek/deepseek-v4-pro` and the writer on `openai/gpt-5.6-luna-pro`. These pro-tier models
> are slower and cost more: on 18 Dec the curator call took ~137 s and the writer ~57 s, and the
> whole run ~273 s. The instance wins; switch back to a flash model if speed or cost matters more.

## Why the research agent was deleted

The previous build ran a five-branch tool-calling agent over SearXNG web search. It never once
delivered an email. Execution 16 is the record:

| Signal | Value |
|---|---|
| `OpenRouter - Research Model` runs | **260** (1320s cumulative model time) |
| `Search the web (SearXNG)` runs | **261** |
| Every recorded tool observation | `[{"response":"No good results found."}]` |
| Model errors, runs 245–259 | `Payment required - perhaps check your payment details?` |
| `Research Agent` output | main[0]: **0 items** · main[1]: **5 items** |
| Wall clock | 525s, no email. Run 17 then hit 1388s before being cancelled. |

**SearXNG was returning nothing at all.** Reproduced directly from inside the n8n container:

```
GET http://host.docker.internal:2525/search?q=radiology&format=json
{"results": [], "unresponsive_engines": [
   ["brave","too many requests"], ["duckduckgo","CAPTCHA"],
   ["google cse","too many requests"], ["startpage","Suspended: CAPTCHA"]]}
```

Every free upstream engine was CAPTCHA-banned or rate-limited, and the n8n SearXNG tool reads the
`results` array only — Wikipedia infoboxes do not count. The agent's system prompt said *"If results
are empty… DO NOT conclude there is no news — reformulate"*, so each branch reformulated ~50 times
against a dead backend until the OpenRouter account hit its limit. Running five branches
concurrently made the bans worse, not better: a self-reinforcing spiral.

**`maxIterations: 3` did not bind.** It was set correctly on the node, but the V3 agent's guard in
`ToolsAgent/V3/helpers/checkMaxIterations.js` only fires when `response.metadata.iterationCount` is
defined, and `executeBatch.js` keeps `metadata` from only the first item that emits actions. Agent
tracing for the run reports `ai.agent.iteration.count: 0`. Do not rely on this parameter as a cost
ceiling.

The deeper point is architectural: **a tool-calling agent doing open-ended web search is the wrong
shape for a daily news digest.** It performed 261 searches to find what a dozen RSS feeds publish
for free, with structured publication timestamps, in about a second each.

## What the rewrite buys

| Signal | Agent build (run 16) | RSS build |
|---|---|---|
| Model calls | 260 | **2** |
| External fetches | 261 searches | 15 feed reads |
| Wall clock | 525s, no email | target **30–60s** |
| Freshness | model judged dates it could not see | `Filter` on the feed's own timestamp |
| Fabricated URLs | possible | impossible — curator can only cite supplied links |
| Repeats across days | prompt instruction, unenforceable | `RemoveDuplicates` keyed on `link` |

Nothing editorial was lost. The five `focus` blocks from the old `Research topics` Set node and the
reader profile, evidence and ranking rules from the agent's system prompt all moved into the
Curator's system prompt. The Writer node and its prompt are unchanged.

## Feeds

All 15 pre-flighted from inside the container using the exact headers RSS Read v1.2 sends
(`User-Agent: rss-parser` plus the relaxed `Accept`). All returned 200 and parsed.

| Feed | Items | Fresh in 72h at build time |
|---|---|---|
| Fierce Healthcare | 25 | 14 |
| Healthcare Dive | 10 | 8 |
| MedTech Dive | 10 | 8 |
| Radiology Business | 100 | 6 |
| STAT Health Tech | 20 | 3 |
| npj Digital Medicine | 8 | 8 |
| Nature Medicine | 8 | 4 |
| FDA Press Releases | 20 | 3 |
| FDA MedWatch | 20 | 1 |
| FDA Recalls | 20 | 3 |
| Federal Register (AI medical device) | 7 | 0 |
| EU Digital Strategy | 10 | 0 |
| Hugging Face Blog | 835 | 2 |
| Google Research Blog | 100 | 0 |
| Hacker News "healthcare AI" | 20 | 0 |

Roughly 60 candidates survive the 72h filter, rendering to ~24,000 characters (~6k tokens) for the
curator. The regulatory and tooling feeds contribute zero on most days by nature — that is expected,
not a fault. They exist to catch the days something happens.

**Rejected, do not re-add:** `healthcareitnews.com` (403), `auntminnie.com` (403),
`mobihealthnews.com` (403 to every User-Agent tried), `healthitanalytics.com` (404),
`beckershospitalreview.com` (404), `arxiv.org` cs.CV and eess.IV (200 but zero items via both
`export.arxiv.org` and `rss.arxiv.org`), `nature.com/subjects/medical-research.rss` (worked, but
contributed 30 of 77 candidates with none AI-related — cystic fibrosis caregiving, bone screws — and
no summaries; replaced by npj Digital Medicine and Nature Medicine).

## Traps found the hard way

Each was read from the installed node source or reproduced against live feeds. None of it is
recalled.

**1. RSS Read must be `typeVersion: 1.2`.** `RssFeedRead.node.js:71-77`:

```js
let itemsLength = items.length ? 1 : 0;
if (nodeVersion >= 1.1) { itemsLength = items.length; }
```

At version 1.0 the node reads **only the first input item** — 14 of 15 feeds would vanish with no
error at all. Version 1.2 additionally sends `useRelaxedAcceptHeader`, which several of these feeds
need.

**2. Feed dates are not consistently parseable.** Radiology Business emits proper RFC-822
(`Thu, 06 Aug 2026 21:52:44 +0000`). Fierce Healthcare emits `Aug 6, 2026 1:11pm`, which
`rss-parser` cannot normalise — **`isoDate` was undefined on 0 of 25 items**, so a naive
`isoDate`-based filter silently drops the single most productive feed. Inserting a space before
`am`/`pm` makes V8's `Date` accept it:

```
String($json.isoDate || $json.pubDate || '').replace(/(\d)(am|pm)$/i, '$1 $2')
```

The filter compares age in hours against 72. An unparseable date yields `NaN`, and `NaN < 72` is
false, so undated items and RSS-Read error items are dropped without needing a special case.

**3. Some feeds return a title that is not a string.** Fierce wraps its title in an `<a href>` tag,
so xml2js parses it into a **null-prototype object**:

```js
[Object: null prototype] { a: [ { _: 'the real title', $: { href: '...' } } ] }
```

`String()` on a null-prototype object throws `Cannot convert object to primitive value` — there is
no `toString` in its prototype chain. This killed all 25 Fierce items in the dry run. The
`Normalize item` node unwraps the common shapes and falls back to empty rather than throwing.

**4. `alwaysOutputData: true` on `Bundle for curator`.** On a quiet day, or once cross-execution
de-duplication has been running a while, every item can be filtered away. n8n skips a node with no
input items, so without this flag the entire downstream chain never runs and the user gets silence
instead of a brief saying there was nothing.

**5. The public REST API rejects `settings.binaryMode`.** It returns
`request/body/settings must NOT have additional properties`. The property is real and the instance
stores it, but it is settable only through MCP or the UI. `executionTimeout` **is** accepted. It
was set to 300 s so nothing can ever run for 23 minutes again, then raised to **600 s** on
2026-12-18 after execution 839 was cancelled at 300 s mid-curator. A timeout cancel skips the error
branch entirely, so the alert email does not fire: size the limit to the slowest real run.

**6. Testing consumes the de-duplication store.** A second test run the same day returns near-zero
items and looks broken when it is working perfectly. `RemoveDuplicates` has a
`clearDeduplicationHistory` operation — use it between test runs.

**7. No braces in either prompt.** LangChain parses `{` and `}` in prompt templates as variable
delimiters. Both system prompts are verified brace-free by `build-workflow.js`, and `Normalize item`
strips braces out of feed titles and summaries so no article can inject them.

## Decisions and why

**Two model calls, not six.** An earlier sketch wrote one LLM call per section. The curator sees all
~60 candidates at ~6k tokens, which is small enough to do selection, sectioning and write-up in a
single call — and cross-section de-duplication and Top Story selection *need* the whole set anyway.

**Basic LLM Chain for both, not an Agent.** Neither stage has tools or needs a tool-selection loop.

**The `Feed list` Set node earns its place.** The project rule against Sets targets *mapping* Sets
feeding one consumer. This is a data-origination node: the work-list of feeds, editable in the UI
without touching code. It feeds SplitOut, which turns the array into the 15 items RSS Read fans out
over — the same Set + SplitOut idiom the previous build used for topics.

**`Normalize item` is not a mapping Set either.** Raw RSS items carry full `content:encoded` HTML;
120 of those would blow up the curator prompt. It projects each item to five fields and is what
makes sorting and de-duplication possible at all, since Fierce items have no `isoDate` to sort on.

**Source attribution is derived, not threaded.** `new URL($json.link).hostname` in `Normalize item`,
rather than carrying the feed name through RSS Read. The node does set `pairedItem: [{item: i}]` so
`$('Split out feeds').item.json.name` would also resolve — hostname is simply less fragile.

**Fence-stripping stays inlined at the Gmail node:**

```
={{ $json.text.replace(/^\s*```(?:html)?\s*/i, '').replace(/```\s*$/, '').trim() }}
```

LLMs habitually wrap HTML output in a fence, which would otherwise render as literal backticks at
the top of the email.

**Error branches converge on one alert node.** Both chains use `onError: continueErrorOutput` with
`main[1]` wired to `Alert: run failed (Gmail)`, and both carry `retryOnFail` (2 tries, 5s apart).
Without it a scheduled 9 AM job fails silently.

## Credentials

| Credential | Type | Status |
|---|---|---|
| Lord Bruts OpenRouter | `openRouterApi` | Attached to both OpenRouter nodes ✓ |
| Bruts Almighty | `gmailOAuth2` | Attached to both Gmail nodes ✓ |
| SearXNG (local docker) | `searXngApi` | **No longer used** by this workflow; credential left in the instance |

Gmail OAuth redirect URI: now the ngrok domain (`https://<ngrok-domain>/rest/oauth2-credential/callback`),
because n8n builds it from `WEBHOOK_URL`. It was `http://localhost:5678/...` on the old setup.
**Reconnect the credential while signed in to n8n at the ngrok URL**, not localhost, or the callback
shows `Error: Unauthorized`. If the Google Cloud app is still in *Testing*, the token expires every
7 days; publish the app to stop the weekly reconnect.

The exported `workflow.json` deliberately carries no `credentials` blocks — credential IDs are
instance-specific. After importing the file, reattach both.

> When replacing this workflow via a full update, credentials must be copied forward by node id
> before the write. A full PUT replaces the nodes array wholesale, and any node arriving without its
> `credentials` block silently loses the attachment.

## Instance findings still worth keeping

**SearXNG is reached at `http://host.docker.internal:2525`, not `localhost:2525`.** n8n runs in
Docker, so `localhost` inside that container is n8n itself. Not used by this workflow any more, but
true for any other that wants it. Note its engines are currently CAPTCHA-banned; it needs unblocked
engines (Mojeek, Marginalia, Bing) and a rate limiter before it is useful again.

**The cloudflared tunnel is not used and should not be.** Its URL changes on every Docker restart,
which would silently break a scheduled workflow.

**Instance timezone is already `Africa/Lagos`** (`TZ` and `GENERIC_TIMEZONE` on the container).
`settings.timezone` is pinned anyway so the export is correct anywhere.

## Verification status

Verified:

- All 15 feeds fetched with the node's exact headers: 200 and parsed, 1213 raw items.
- The Filter, Normalize, dedupe, sort and limit expressions replayed against live feed data:
  **60 items survive the 72h window, 0 normalize errors, 0 braces in the rendered candidate list.**
- Deployed to the instance and read back: 16 nodes, all 16 connections correct, both error branches
  on `main[1]` reaching the alert node, no orphan nodes, all 4 credentials still attached.
- `build-workflow.js` regenerates `workflow.json` byte-identically to what was deployed.

- **Live end-to-end on 2026-12-18 (executions 840–843):** 15 feeds → 457 items → 84 fresh →
  1 bundle → curator → writer → Gmail sent (843). Run step by step after 839 timed out at 300 s.
  Checked against the list below: styled HTML, no leading fence, Top Story, all five sections,
  "One Thing To Learn Today", a "Why this matters" and "Content angle" on all 15 items, every one of
  the 15 links taken from the feed input (none invented), all dated 16–18 Dec.
  **Flaw found:** the Top Story also appeared again inside the Radiology section.

**Not yet done:**

- `validate_workflow` has not been run (needs MCP).
- No single uninterrupted scheduled run yet at the 600 s limit.

First-run checklist for the email: renders as styled HTML not raw markup; no leading ``` fence; all
five sections present in order; a Top Story chosen; "One Thing To Learn Today" present; no story
repeated across sections; every source link resolves; dates genuinely recent.

## Known risks

- **Thin summaries.** npj, Nature Medicine, Hugging Face and Google Research publish titles with no
  summary. The curator is instructed to say less rather than extrapolate, so those items will read
  short. If the brief reads shallow, add an HTTP Request node fetching the top ~10 article pages —
  it costs wall-clock time, so do not add it pre-emptively.
- **Regulatory coverage is the weakest section.** Three FDA feeds plus Federal Register and the EU
  contributed 6 fresh items at build time and often contribute none. A section reading "No
  significant developments" repeatedly is a signal to find better sources, not a bug.
- **(Applies if you switch back to flash.) `~deepseek/deepseek-v4-flash-latest` is a floating alias.** It resolves to the newest model in
  the family, so behaviour can change with no edit here. Pin a dated model if reproducibility
  matters more than freshness.
- **OpenRouter hit its spend limit during the agent build.** Two calls a run makes that far less
  likely, but watch the first run to establish a per-run cost baseline.
- **Cross-execution de-duplication grows monotonically** up to `historySize: 10000` links. At ~60
  links a day that is roughly five months before the oldest entries start rotating out.
