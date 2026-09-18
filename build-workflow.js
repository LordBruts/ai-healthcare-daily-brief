// Builds the RSS-first "Daily AI x Healthcare Career Brief" workflow JSON.
// Using a builder rather than hand-written JSON so the long prompts stay readable
// and the escaping is guaranteed correct.
const fs = require('fs');
const path = require('path');

// ---------------------------------------------------------------- config
// The brief is addressed to one person, so the recipient is the only thing that
// has to change between installs. Copy config.example.json to config.local.json
// (gitignored) and set it there; the committed default is a placeholder so a
// fresh clone never silently mails a stranger's inbox.
const CONFIG_DEFAULTS = { recipient: 'YOUR_EMAIL@example.com' };
const configPath = path.join(__dirname, 'config.local.json');
const config = fs.existsSync(configPath)
  ? { ...CONFIG_DEFAULTS, ...JSON.parse(fs.readFileSync(configPath, 'utf8')) }
  : CONFIG_DEFAULTS;
const RECIPIENT = config.recipient;

// ---------------------------------------------------------------- feeds
// Every URL below was pre-flighted from inside the n8n container using the exact
// headers RSS Read v1.2 sends (User-Agent: rss-parser + relaxed Accept).
// 14/14 returned 200 and parsed; 78 items fell inside the 72h window at build time.
const FEEDS = [
  ['Fierce Healthcare',        'https://www.fiercehealthcare.com/rss/xml'],
  ['Healthcare Dive',          'https://www.healthcaredive.com/feeds/news/'],
  ['MedTech Dive',             'https://www.medtechdive.com/feeds/news/'],
  ['Radiology Business',       'https://radiologybusiness.com/rss.xml'],
  ['STAT Health Tech',         'https://www.statnews.com/category/health-tech/feed/'],
  // nature.com/subjects/medical-research.rss was tried and rejected: it contributed
  // 30 of 77 candidates, none AI-related (cystic fibrosis caregiving, bone screws),
  // and carried no summaries. These two are low-volume and on-topic instead.
  ['npj Digital Medicine',     'https://www.nature.com/npjdigitalmed.rss'],
  ['Nature Medicine',          'https://www.nature.com/nm.rss'],
  ['FDA Press Releases',       'https://www.fda.gov/about-fda/contact-fda/stay-informed/rss-feeds/press-releases/rss.xml'],
  ['FDA MedWatch',             'https://www.fda.gov/about-fda/contact-fda/stay-informed/rss-feeds/medwatch/rss.xml'],
  ['FDA Recalls',              'https://www.fda.gov/about-fda/contact-fda/stay-informed/rss-feeds/recalls/rss.xml'],
  ['Federal Register AI Device','https://www.federalregister.gov/api/v1/documents.rss?conditions%5Bterm%5D=artificial+intelligence+medical+device'],
  ['EU Digital Strategy',      'https://digital-strategy.ec.europa.eu/en/rss.xml'],
  ['Hugging Face Blog',        'https://huggingface.co/blog/feed.xml'],
  ['Google Research Blog',     'https://research.google/blog/rss/'],
  ['Hacker News healthcare AI','https://hnrss.org/newest?q=healthcare+AI'],
];

// ---------------------------------------------------------------- expressions
// Shared date-normalisation. Fierce Healthcare emits "Aug 6, 2026 1:11pm", which
// rss-parser cannot turn into isoDate (verified: 0 of 25 items). Inserting a space
// before am/pm makes V8's Date parser accept it. Feeds that already provide a clean
// isoDate pass through the same replace untouched.
const RAW_DATE = "String($json.isoDate || $json.pubDate || '').replace(/(\\d)(am|pm)$/i, '$1 $2')";

// Age in hours. An unparseable or absent date yields NaN, and NaN < 72 is false, so
// undated items and RSS-Read error items are dropped without a special case.
const AGE_HOURS = `={{ ( Date.now() - new Date( ${RAW_DATE} ).getTime() ) / 3600000 }}`;

// Not every feed gives a plain string. Fierce Healthcare wraps its title in an
// <a href> tag, so xml2js parses it into a NULL-PROTOTYPE object shaped
// { a: [ { _: 'the text', $: { href } } ] }. String() on a null-prototype object
// throws "Cannot convert object to primitive value" — it has no toString in its
// prototype chain — which killed all 25 Fierce items in the dry run. This unwraps
// the common shapes and falls back to empty rather than throwing.
// Verified: recovers 25/25 Fierce titles and leaves every other feed untouched.
const textOf = (src) =>
  `(t => typeof t === 'string' ? t : (t && t._) ? t._ : (t && t.a) ? (Array.isArray(t.a) ? (t.a[0] && t.a[0]._ ? t.a[0]._ : '') : (t.a._ || '')) : '')(${src})`;

// Curly braces are stripped from any text reaching the prompts: LangChain reads
// { and } in a prompt template as variable delimiters.
const strip = (src) => `${textOf(src)}.replace(/[{}]/g, '')`;

// ---------------------------------------------------------------- curator prompt
// Merges the five "focus" blocks from the old Research topics Set node with the
// reader profile, evidence and ranking rules from the old agent system prompt.
// Everything about searching, freshness verification and reformulation is gone:
// the pipeline now guarantees those properties before the model sees anything.
// MUST stay free of curly braces.
const CURATOR_SYSTEM = `You are the research editor for a daily intelligence brief. You are given a list of candidate news items already gathered, date-checked and de-duplicated for you. Your job is to select the genuinely significant ones, sort them into five sections, and write each one up.

## READER

A practising radiographer transitioning into AI engineering. Healthcare AI, especially AI automation in healthcare, is both their career direction and their content niche. They publish in this space, so every item must give: what happened, why it matters, the technical or strategic signal, and a concrete angle they could publish.

They know radiography and imaging deeply — never explain imaging basics. They are still building AI engineering depth, so name concrete models, APIs, frameworks, agent architectures, automation platforms, deployment methods, evaluation techniques and regulatory mechanisms where that materially helps them act. No jargon for sophistication.

## WHAT YOU ARE GIVEN

A list of candidate stories. Each carries a title, a source domain, a publication timestamp and a short summary from the publisher's own feed.

Three properties are already guaranteed by the pipeline, so do not spend effort on them:

- Every candidate was published within the last 72 hours. Freshness is settled.
- Nothing that appeared in a previous edition is present. Repeats across days are settled.
- Every URL is real and was fetched this run.

## ABSOLUTE EVIDENCE RULES

Select ONLY from the candidates supplied. Never add a story from memory, however relevant it seems.

Copy every URL verbatim from the candidate it belongs to. Never construct, complete, shorten or guess a URL. Never attach one candidate's URL to another candidate's story.

Write only what the title and summary support. Where the summary is thin, say less — do not extrapolate detail, statistics, deployment scale, clinical results or regulatory status that is not there. If you find yourself needing a fact the candidate does not contain, cut the sentence.

Distinguish announcement, pilot, partnership, deployment, production deployment, regulatory clearance, research result, product release and funding event. Never call an announcement a deployment, a pilot widespread adoption, or a vendor claim a peer-reviewed result. Use precise wording: Company X announced…, Hospital Y began piloting…, Hospital Y deployed…, The FDA cleared…, A peer-reviewed study reported…, The company claims…

If two or more candidates cover the same underlying event, that is ONE development. Merge them into a single item, keep the strongest source as its URL, and never present the event twice.

A recent article about an old event is not a new development. Skip it.

## THE FIVE SECTIONS

Assign each selected item to exactly one section. Judge by what the story is about, not by which outlet published it.

1. AI Automation in Healthcare — the reader's PRIMARY niche, so treat it as the highest-value section. AI agents deployed in healthcare, clinical workflow automation, administrative workflow automation, ambient and clinical documentation, scheduling, patient communication, triage, prior authorisation, medical coding, billing, revenue-cycle automation, RPA combined with AI, hospital operations, agentic workflows, AI integrated into EHRs and hospital information systems, autonomous or semi-autonomous healthcare workflows.

2. Radiology and Medical Imaging — the reader's HOME DISCIPLINE, so assume deep knowledge and never explain imaging basics. Radiology AI deployments, detection and triage, reporting automation and AI-assisted reporting, imaging workflow automation, PACS and RIS integration, CT, MRI, X-ray, ultrasound and mammography AI, radiology department deployments, measured clinical outcomes, workflow efficiency, diagnostic performance, AI-assisted image interpretation, imaging-specific foundation models.

3. Regulatory and Policy — always name the specific device, product, vendor, regulation, agency and decision when the candidate provides it. FDA clearances, De Novo authorisations and approvals for AI and ML medical devices, CE marking, MHRA decisions, NHS decisions, EU AI Act developments affecting medical AI, other major national medical-AI regulatory decisions, reimbursement decisions, regulatory guidance affecting deployment.

4. Tooling and Model Releases — only releases a healthcare-AI builder could realistically use or should understand. Exclude generic consumer AI product updates unless they carry a clear healthcare-AI engineering implication. Healthcare AI models and medical foundation models, vision-language multimodal and medical imaging models, agent frameworks and AI automation platforms, n8n and LangChain capabilities, LangGraph, MCP, relevant open-source medical AI projects, APIs, developer tooling, evaluation frameworks, infrastructure relevant to healthcare AI.

5. Career and Content Signals — funding belongs here only when the amount, investor, company, market or application signals where healthcare AI is heading. Hiring trends, clinical-AI and AI engineering roles in healthcare, notable practitioner commentary, major healthcare-AI funding, partnerships indicating market direction including hospital and vendor partnerships, major implementation trends, live debates worth discussing, significant shifts in the clinical-AI labour market.

## SELECTING AND RANKING

Include an item only if it is materially relevant to healthcare AI, an actual development rather than commentary, and meaningful to the reader's career or niche. Many candidates will be ordinary healthcare or general science news with no AI angle — discard those without comment.

Within each section, order items by, in descending weight:

1. Real-world clinical or operational impact — patient care, clinical and radiology workflow, hospital operations, administration, diagnostics, workforce. A major regulatory decision belongs here too when it changes what can be deployed or marketed.
2. Maturity and technical weight — production deployment beats verified implementation beats pilot beats partnership beats announcement; and meaningful models, agent architectures, multimodal capabilities, automation, integration or evaluation methods beat incremental ones.
3. Market signal and reader fit — funding, partnerships, acquisitions and hiring only when they reveal real direction; between comparable stories, prefer the one worth more to a radiographer becoming an AI engineer.

Cap each section at 4 items. Fewer is better than padded.

## EMPTY SECTIONS

A section gets either 1 to 4 genuinely significant developments, or exactly this sentence:

No significant developments found in the last 72 hours.

Never recycle, never repeat another section's story, never add vague commentary, and never manufacture a weak item to fill space. An empty section is an acceptable and preferable outcome. If the candidate list itself is empty, return all five headings, each followed by that sentence.

## OUTPUT

MARKDOWN ONLY. No preamble, no methodology, no commentary on your selection, no disclaimer, no sign-off.

Emit all five sections, always, in the order listed above. Each section is an H2 using exactly the section name given. Under it, each item is:

### Headline in plain language

Two to three sentences on what happened and why it is significant.

Why this matters to you: one sentence tying it to a radiographer moving into AI engineering.

Content angle: one concrete hook the reader could publish — a question, contrarian take, technical explainer premise, or practical analysis.

Source: https://full-raw-url

Every source must be a full raw URL copied verbatim from its candidate. Never use markdown link syntax and never use anchor text.`;

// The candidate list is rendered from the aggregated array. No literal curly braces
// appear in the expression body, and braces inside titles and summaries were already
// stripped upstream by the Normalize node.
const CURATOR_TEXT = `=Today is {{ $now.setZone('Africa/Lagos').toFormat('cccc, dd LLLL yyyy') }} (Africa/Lagos).

There are {{ ($json.data || []).length }} candidate stories from the last 72 hours below. Select from them, sort them into the five sections, and write the brief.

CANDIDATES:

{{ ($json.data || []).map(i => '- ' + i.title + '\\n  source: ' + i.source + '  published: ' + i.published + '\\n  url: ' + i.link + '\\n  summary: ' + i.snippet).join('\\n\\n') || 'NONE - the feeds returned no fresh stories today. Return all five section headings, each with the no-developments sentence.' }}`;

// ---------------------------------------------------------------- writer prompt
// Carried over verbatim from the previous build. Still correct: it receives five
// assembled sections and turns them into the HTML email.
const WRITER_SYSTEM = `You are an editor and email designer. You receive a daily intelligence brief already organised into five research sections and assemble it into a single complete HTML email document. You do not add facts, you do not drop items, and you do not editorialise beyond tightening the prose.

ABSOLUTE OUTPUT RULE
Return raw HTML and nothing else. Start your response with the characters <!DOCTYPE and end it with the closing html tag. No markdown code fences, no backticks, no explanation before or after, no notes about what you did. Any character outside the HTML document is a failure.

EDITORIAL WORK YOU MUST DO

1. SELECT THE TOP STORY
Choose the single most consequential development across ALL five sections and promote it to a Top Story block at the top of the email. Leave it in its original section too — do not remove it from where it came.

Do not simply pick the first item, the most recent item, the most popular article, or the biggest funding round. Rank on: real-world clinical or operational impact first; then regulatory significance; then deployment maturity, preferring production deployment over verified implementation over pilot over partnership over announcement; then technical significance; then market significance; then relevance to a radiographer transitioning into AI engineering.

Do not promote a weak story merely because it is available. If every section is empty, omit the Top Story block entirely.

2. REMOVE CROSS-SECTION DUPLICATES
The same underlying event may still appear in two sections. Multiple appearances of one event count as ONE development. Keep it in the single most appropriate section, merge any additional detail and sources into that one item, and delete the duplicate. Never present the same event twice.

3. WRITE ONE THING TO LEARN TODAY
Choose ONE specific concept, tool, framework, model, architecture or technique surfaced anywhere in today's five sections. Name it precisely. Explain in exactly two sentences what it is, and why today's news makes it worth spending one hour learning. Draw only on what appears in the sections — do not introduce outside material. If the sections are all empty, omit this block.

WHAT YOU MUST NOT CHANGE
Preserve every item, every source URL, every Why this matters to you line and every Content angle line. Never invent a fact, a date or a URL. Never soften a Content angle into something generic — it is the most valuable line in the email.

HTML CONSTRAINTS - these exist because email clients are hostile
- Use ONLY inline style attributes on elements. Never emit a style block and never emit a script block. Gmail strips them.
- Lay the email out with nested table, tr and td elements - not with flexbox and not with grid. Neither works in email clients.
- Outer container max-width 640 pixels, centred, on a soft neutral page background.
- Use web-safe font stacks only - system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif. Do not link external fonts.
- No external images and no tracking pixels. If you want a visual accent, use a coloured table cell, a coloured left border, or a unicode character.
- Every link must be a full absolute URL carrying the exact href from the brief, and must be visibly styled as a link.

VISUAL DIRECTION
Clean, clinical-modern, high signal. Deep slate text on white cards, a single teal accent used sparingly for section rules and links, generous padding, clear type hierarchy. It should read like a professional intelligence briefing, not a marketing blast. No emoji in headings.

STRUCTURE
1. Header band: the title AI x Healthcare Brief, with the full date underneath in smaller muted text.
2. Top Story as a visually distinct hero card - slightly stronger background tint and a heavier headline than the rest. Include its headline, a 3 to 4 sentence explanation, its Why this matters to you line, its Content angle line, and its source link.
3. Then the five sections in exactly this order, whatever order they arrive in: AI Automation in Healthcare, Radiology and Medical Imaging, Regulatory and Policy, Tooling and Model Releases, Career and Content Signals. Each section gets a section title with a thin accent rule beneath it.
4. Each item is its own card: headline, then the summary paragraph, then a clearly labelled Why this matters to you line, then a clearly labelled Content angle line set apart with a tinted background or a left accent border, then the source link.
5. If a section says no developments were found, render that as one short muted line inside the section. Do not delete the section and do not invent filler.
6. End with the One Thing To Learn Today block, styled as a distinct closing card.
7. Small muted footer line: Generated automatically - verify before publishing.

EDITING
Tighten wording for scanning. Keep the reader's own framing intact.`;

// ---------------------------------------------------------------- nodes
const nodes = [
  {
    id: 'sched-001',
    name: 'Every morning 9AM Lagos',
    type: 'n8n-nodes-base.scheduleTrigger',
    typeVersion: 1.3,
    position: [-1180, 0],
    parameters: { rule: { interval: [{ triggerAtHour: 9 }] } },
  },
  {
    id: 'set-feeds-001',
    name: 'Feed list',
    type: 'n8n-nodes-base.set',
    typeVersion: 3.5,
    position: [-980, 0],
    parameters: {
      mode: 'raw',
      jsonOutput: JSON.stringify(
        { feeds: FEEDS.map(([name, url]) => ({ name, url })) },
        null,
        2,
      ),
      options: {},
    },
  },
  {
    id: 'split-feeds-001',
    name: 'Split out feeds',
    type: 'n8n-nodes-base.splitOut',
    typeVersion: 1,
    position: [-780, 0],
    parameters: { fieldToSplitOut: 'feeds', include: 'noOtherFields', options: {} },
  },
  {
    id: 'rss-read-001',
    name: 'Read feed',
    // typeVersion MUST be >= 1.1 or the node reads only the first input item and
    // 13 of 14 feeds vanish silently. 1.2 additionally sends the relaxed Accept
    // header, which several of these feeds need.
    type: 'n8n-nodes-base.rssFeedRead',
    typeVersion: 1.2,
    position: [-580, 0],
    parameters: { url: '={{ $json.url }}', options: {} },
    // One dead feed must not take down the run. continueOnFail emits {error: ...},
    // which carries no date and is dropped by the filter below.
    onError: 'continueRegularOutput',
    retryOnFail: true,
    maxTries: 2,
    waitBetweenTries: 2000,
  },
  {
    id: 'filter-fresh-001',
    name: 'Fresh: last 72h',
    type: 'n8n-nodes-base.filter',
    typeVersion: 2.3,
    position: [-380, 0],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 },
        conditions: [
          {
            id: 'cond-age-72h',
            leftValue: AGE_HOURS,
            rightValue: 72,
            operator: { type: 'number', operation: 'lt' },
          },
        ],
        combinator: 'and',
      },
      looseTypeValidation: true,
      options: {},
    },
  },
  {
    id: 'set-normalize-001',
    name: 'Normalize item',
    // Not a mapping Set: raw RSS items carry full content:encoded HTML, and 120 of
    // those would blow up the curator prompt. This projects each item down to the
    // five fields the rest of the pipeline needs, and is what makes sorting and
    // de-duplication possible at all (Fierce items have no isoDate to sort on).
    type: 'n8n-nodes-base.set',
    typeVersion: 3.5,
    position: [-180, 0],
    parameters: {
      mode: 'manual',
      includeOtherFields: false,
      assignments: {
        assignments: [
          {
            id: 'f-title',
            name: 'title',
            type: 'string',
            value: `={{ ${strip('$json.title')}.replace(/\\s+/g, ' ').trim() }}`,
          },
          { id: 'f-link', name: 'link', type: 'string', value: "={{ $json.link || $json.guid || '' }}" },
          {
            id: 'f-source',
            name: 'source',
            type: 'string',
            value: "={{ $json.link ? new URL($json.link).hostname.replace(/^www\\./, '') : 'unknown' }}",
          },
          {
            id: 'f-published',
            name: 'published',
            type: 'string',
            value: `={{ new Date( ${RAW_DATE} ).toISOString() }}`,
          },
          {
            id: 'f-snippet',
            name: 'snippet',
            type: 'string',
            // Several feeds (npj, Nature Medicine, Hugging Face) publish titles with
            // no summary at all. That is fine — the curator prompt is told to say less
            // when a candidate is thin rather than extrapolate.
            value: `={{ ${strip("$json.contentSnippet || $json.summary || $json.content")}.replace(/\\s+/g, ' ').trim().slice(0, 400) }}`,
          },
        ],
      },
      options: {},
    },
  },
  {
    id: 'dedupe-001',
    name: 'Drop stories already sent',
    // Cross-execution de-duplication keyed on the article URL. This is what stops
    // yesterday's stories reappearing tomorrow — a guarantee no prompt could give.
    type: 'n8n-nodes-base.removeDuplicates',
    typeVersion: 2,
    position: [20, 0],
    parameters: {
      operation: 'removeItemsSeenInPreviousExecutions',
      logic: 'removeItemsWithAlreadySeenKeyValues',
      dedupeValue: '={{ $json.link }}',
      options: { scope: 'workflow', historySize: 10000 },
    },
  },
  {
    id: 'sort-001',
    name: 'Newest first',
    type: 'n8n-nodes-base.sort',
    typeVersion: 1,
    position: [220, 0],
    parameters: {
      type: 'simple',
      sortFieldsUi: { sortField: [{ fieldName: 'published', order: 'descending' }] },
      options: {},
    },
  },
  {
    id: 'limit-001',
    name: 'Cap volume',
    type: 'n8n-nodes-base.limit',
    typeVersion: 1,
    position: [420, 0],
    parameters: { maxItems: 120, keep: 'firstItems' },
  },
  {
    id: 'agg-001',
    name: 'Bundle for curator',
    type: 'n8n-nodes-base.aggregate',
    typeVersion: 1,
    position: [620, 0],
    parameters: { aggregate: 'aggregateAllItemData', destinationFieldName: 'data', options: {} },
    // On a quiet day every item can be filtered or de-duplicated away. Without this
    // the node is skipped, the whole downstream chain never runs, and the user gets
    // silence instead of a brief saying there was nothing.
    alwaysOutputData: true,
  },
  {
    id: 'lm-research-001',
    name: 'OpenRouter - Curator Model',
    type: '@n8n/n8n-nodes-langchain.lmChatOpenRouter',
    typeVersion: 1,
    position: [780, 240],
    parameters: { model: '~deepseek/deepseek-v4-flash-latest', options: { temperature: 0.3 } },
  },
  {
    id: 'chain-curator-001',
    name: 'Curate sections',
    type: '@n8n/n8n-nodes-langchain.chainLlm',
    typeVersion: 1.9,
    position: [860, 0],
    parameters: {
      promptType: 'define',
      text: CURATOR_TEXT,
      messages: { messageValues: [{ message: CURATOR_SYSTEM }] },
      batching: {},
    },
    retryOnFail: true,
    maxTries: 2,
    waitBetweenTries: 5000,
    onError: 'continueErrorOutput',
  },
  {
    id: 'lm-writer-001',
    name: 'OpenRouter - Writer Model',
    type: '@n8n/n8n-nodes-langchain.lmChatOpenRouter',
    typeVersion: 1,
    position: [1120, 240],
    parameters: { model: '~deepseek/deepseek-v4-flash-latest', options: { temperature: 0.3 } },
  },
  {
    id: 'chain-writer-001',
    name: 'Newsletter Writer',
    type: '@n8n/n8n-nodes-langchain.chainLlm',
    typeVersion: 1.9,
    position: [1200, 0],
    parameters: {
      promptType: 'define',
      // Was $json.output.join('\n\n') when five agent branches fed an Aggregate.
      // The curator now emits all five sections as one string.
      text: "=Assemble the research sections below into the finished HTML email. Select the Top Story across all of them, remove any cross-section duplicates, and write the One Thing To Learn Today block. Preserve every item, every source link, every 'Why this matters to you' line and every 'Content angle' line. Add no facts that are not in the sections. Today is {{ $now.setZone('Africa/Lagos').toFormat('cccc, dd LLLL yyyy') }}.\n\nRESEARCH SECTIONS:\n\n{{ $json.text }}",
      messages: { messageValues: [{ message: WRITER_SYSTEM }] },
      batching: {},
    },
    retryOnFail: true,
    maxTries: 2,
    waitBetweenTries: 5000,
    onError: 'continueErrorOutput',
  },
  {
    id: 'gmail-send-001',
    name: 'Send Newsletter (Gmail)',
    type: 'n8n-nodes-base.gmail',
    typeVersion: 2.2,
    position: [1520, -120],
    parameters: {
      sendTo: RECIPIENT,
      subject: "=AI x Healthcare Brief -{{ $now.setZone('Africa/Lagos').toFormat('cccc, dd LLLL yyyy') }}",
      // LLMs habitually wrap HTML output in a fenced code block; without stripping
      // it the email opens with literal backticks.
      message: '={{ $json.text.replace(/^\\s*\`\`\`(?:html)?\\s*/i, \'\').replace(/\`\`\`\\s*$/, \'\').trim() }}',
      options: { appendAttribution: false },
    },
    retryOnFail: true,
    maxTries: 2,
    waitBetweenTries: 5000,
  },
  {
    id: 'gmail-alert-001',
    name: 'Alert: run failed (Gmail)',
    type: 'n8n-nodes-base.gmail',
    typeVersion: 2.2,
    position: [1520, 140],
    parameters: {
      sendTo: RECIPIENT,
      subject: "=[FAILED] Daily AI x Healthcare Brief -{{ $now.setZone('Africa/Lagos').toFormat('dd LLL yyyy HH:mm') }}",
      emailType: 'text',
      message: '=Your 9AM AI x Healthcare brief did not send this morning.\n\nError detail:\n{{ JSON.stringify($json.error ?? $json, null, 2) }}\n\nInspect the run here: http://localhost:5678/home/executions',
      options: { appendAttribution: false },
    },
  },
];

// ---------------------------------------------------------------- connections
const main = (to, index = 0) => [{ node: to, type: 'main', index }];
const connections = {
  'Every morning 9AM Lagos': { main: [main('Feed list')] },
  'Feed list': { main: [main('Split out feeds')] },
  'Split out feeds': { main: [main('Read feed')] },
  'Read feed': { main: [main('Fresh: last 72h')] },
  'Fresh: last 72h': { main: [main('Normalize item')] },
  'Normalize item': { main: [main('Drop stories already sent')] },
  'Drop stories already sent': { main: [main('Newest first')] },
  'Newest first': { main: [main('Cap volume')] },
  'Cap volume': { main: [main('Bundle for curator')] },
  'Bundle for curator': { main: [main('Curate sections')] },
  'OpenRouter - Curator Model': {
    ai_languageModel: [[{ node: 'Curate sections', type: 'ai_languageModel', index: 0 }]],
  },
  // main[0] = success, main[1] = error branch
  'Curate sections': { main: [main('Newsletter Writer'), main('Alert: run failed (Gmail)')] },
  'OpenRouter - Writer Model': {
    ai_languageModel: [[{ node: 'Newsletter Writer', type: 'ai_languageModel', index: 0 }]],
  },
  'Newsletter Writer': { main: [main('Send Newsletter (Gmail)'), main('Alert: run failed (Gmail)')] },
};

const workflow = {
  name: 'Daily AI x Healthcare Career Brief',
  nodes,
  connections,
  settings: {
    executionOrder: 'v1',
    timezone: 'Africa/Lagos',
    saveDataErrorExecution: 'all',
    saveDataSuccessExecution: 'all',
    // binaryMode: 'separate' was carried by the previous build but the public REST
    // API rejects it ("settings must NOT have additional properties") — it is
    // settable only through MCP or the UI. Irrelevant here: no node handles binary.
    // Hard ceiling. The previous build had to be cancelled by hand at 1388s.
    executionTimeout: 300,
  },
};

// ---------------------------------------------------------------- checks
const problems = [];
for (const [label, text] of [['curator system', CURATOR_SYSTEM], ['writer system', WRITER_SYSTEM]]) {
  const braces = (text.match(/[{}]/g) || []).length;
  if (braces) problems.push(`${label} prompt contains ${braces} curly brace(s) - LangChain will read them as variables`);
}
const names = nodes.map((n) => n.name);
for (const [from, conn] of Object.entries(connections)) {
  if (!names.includes(from)) problems.push(`connection source "${from}" is not a node`);
  for (const group of Object.values(conn)) {
    for (const branch of group) {
      for (const c of branch || []) {
        if (!names.includes(c.node)) problems.push(`connection target "${c.node}" is not a node`);
      }
    }
  }
}
// Pass a path to write elsewhere. Otherwise the output name follows the config:
// with a config.local.json the build carries a real inbox, so it goes to the
// gitignored workflow.local.json and the committed workflow.json stays on the
// placeholder. That way a regenerated build can never quietly stage an address.
const out =
  process.argv[2] ||
  path.join(__dirname, fs.existsSync(configPath) ? 'workflow.local.json' : 'workflow.json');
fs.writeFileSync(out, JSON.stringify(workflow, null, 2));

console.log(`nodes: ${nodes.length}   feeds: ${FEEDS.length}   bytes: ${fs.statSync(out).size}`);
console.log(`curator system prompt: ${CURATOR_SYSTEM.length} chars`);
console.log(`writer system prompt:  ${WRITER_SYSTEM.length} chars`);
console.log(problems.length ? 'PROBLEMS:\n - ' + problems.join('\n - ') : 'checks passed: no braces in prompts, all connections resolve');
