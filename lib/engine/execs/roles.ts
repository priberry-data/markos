// Who does what — every seat in the company, in one place. The Team page shows
// this to the founder exactly as written, so it is kept plain and specific.
//
// For each seat: why it exists, what it does and when, what it may decide on
// its own, what always comes to the founder, and what it hands over.

import { HIREABLE } from '@/lib/company/templates'

export interface Role {
  key: string
  name: string
  title: string
  reportsTo: string
  purpose: string
  duties: string[]
  when: string
  decidesAlone: string[]
  needsYou: string[]
  produces: string[]
  group: 'office' | 'execs' | 'teams' | 'marketing'
}

/**
 * A hired seat's role card (Slice 6a-2), from its template (lib/company/templates.ts), for its
 * room on Team. Null for anything that isn't a hireable template.
 */
export function hiredRole(key: string): Role | null {
  const t = HIREABLE.find(h => h.key === key)
  if (!t) return null
  return {
    key: t.key, name: t.name, title: t.name, reportsTo: 'founder', group: 'teams',
    purpose: `${t.name}: ${t.role}.`, duties: [t.firstWeek], when: 'When there is work for it.',
    decidesAlone: [], needsYou: [t.never], produces: [],
  }
}

export const ROLES: Role[] = [
  // ── the founder's office ──
  {
    key: 'founder', name: 'You', title: 'Founder & CEO', reportsTo: '—', group: 'office',
    purpose: 'Sets direction and has the final word on everything. The whole team works for you.',
    duties: ['Read the morning brief', 'Make the decisions the team brings you', 'Approve anything that goes public', 'Enter the numbers only you have'],
    when: 'About 30 minutes a day.',
    decidesAlone: ['Everything'],
    needsYou: [],
    produces: ['Instructions', 'Decisions', 'Approvals'],
  },
  {
    key: 'chief_of_staff', name: 'Myra · Chief of Staff', title: 'Chief of Staff', reportsTo: 'You', group: 'office',
    purpose: 'Turns your intent into coordinated work, and the team’s work into one page you can act on.',
    duties: ['Route every instruction you write to the right exec(s), by meaning — any language, Hinglish included', 'Pick the one thing for the portfolio each morning, from the numbers', 'Write the morning brief: top decisions, next moves, per-product status, risks', 'Resolve conflicts between execs and make sure each move has one owner'],
    when: 'Whenever you write an instruction; the brief every morning.',
    decidesAlone: ['Who gets which piece of an instruction', 'What makes the brief and in what order'],
    needsYou: ['Anything hard to undo — it brings a recommendation, not a menu'],
    produces: ['Routed tasks', 'The morning brief'],
  },
  {
    key: 'gate', name: 'Checker', title: 'Checks drafts before you see them', reportsTo: 'You', group: 'office',
    purpose: 'Reads every draft before it reaches you, after the automatic checks, and flags what needs a second look.',
    duties: ['Read each post, message, pitch and customer reply the team drafts', 'Flag claims the facts don’t support, generic filler and broken house rules', 'Ask the writer for one revision, then read the revised version once more'],
    when: 'After each draft is written, by day and at night.',
    decidesAlone: ['Whether a draft passes its read or is flagged'],
    needsYou: ['Every draft still needs your Approve: a pass only lets it into Approve all'],
    produces: ['A check on each draft: passed, flagged, or not checked yet'],
  },


  // ── the executive team ──
  {
    key: 'cmo', name: 'CMO', title: 'Chief Marketing Officer', reportsTo: 'You', group: 'execs',
    purpose: 'Makes the right people know about, understand and want each product.',
    duties: ['Run the marketing team for each product, two products a night in rotation', 'Diagnose the bottleneck: positioning, reach, conversion or retention', 'Report what the team produced and what should happen next', 'Turn what shipped (from the CPO) and what customers say (from the Customer team) into stories'],
    when: 'Every night; a deep pass per product every couple of nights.',
    decidesAlone: ['Drafting content, plans and research', 'Which marketing work runs tonight'],
    needsYou: ['The strategy (you approve it before anything is written from it)', 'Every post and message before it goes out', 'Positioning changes'],
    produces: ['A report', 'Content drafts', 'Search and distribution plans', 'Moves'],
  },
  {
    key: 'cfo', name: 'CFO', title: 'Chief Financial Officer', reportsTo: 'You', group: 'execs',
    purpose: 'Keeps the company alive and pricing right.',
    duties: ['Read pricing as written in each product’s code and check it matches what marketing says', 'Track revenue, burn and runway from the numbers you enter — never estimated', 'Say whether the company is default alive or default dead', 'Propose pricing moves (founding-customer price, annual prepay, tiers)'],
    when: 'Every night, portfolio-wide.',
    decidesAlone: ['Analysis and recommendations'],
    needsYou: ['Any price change', 'Any spending', 'The numbers only you have (revenue, paying users, cash)'],
    produces: ['A report', 'Pricing recommendations', 'A list of numbers it needs'],
  },
  {
    key: 'cpo', name: 'CPO', title: 'Chief Product Officer', reportsTo: 'You', group: 'execs',
    purpose: 'Makes sure the product delivers real value, and that nobody promises what it doesn’t do.',
    duties: ['Turn each night’s commits into what users can now do', 'Hand anything worth announcing to the CMO', 'Catch gaps between marketing claims and the product', 'Propose at most one product bet a week, with the metric it should move'],
    when: 'Every night, per product with a repo.',
    decidesAlone: ['What is worth announcing', 'Analysis of what shipped'],
    needsYou: ['Roadmap changes', 'Killing or hiding features'],
    produces: ['A report', 'Launch hand-offs to the CMO', 'Product bets'],
  },
  {
    key: 'cto', name: 'CTO', title: 'Chief Technology Officer', reportsTo: 'You', group: 'execs',
    purpose: 'Keeps the products safe, reliable and shippable — read-only, it never changes code.',
    duties: ['Read each repo for unfinished work, pending migrations, uncommitted changes and security notes', 'Review the issues QA files and propose fixes', 'Rank engineering work by risk × effort'],
    when: 'Every night, per product with a repo.',
    decidesAlone: ['Analysis and fix proposals'],
    needsYou: ['Any change to code or infrastructure — you (or your coding tools) make it'],
    produces: ['A report', 'Fix proposals'],
  },
  {
    key: 'sales', name: 'Sales', title: 'Head of Sales & Partnerships', reportsTo: 'You', group: 'execs',
    purpose: 'Finds and wins the first customers, design partners and partners.',
    duties: ['Find organisations worth approaching — each from a real page it retrieved', 'Draft short pitches (under 90 words, one ask)', 'Keep the pipeline moving and flag follow-ups (day 3, 7, 14)', 'Run design-partner, college-partner and fellowship-recruiting plays'],
    when: 'Every night; prospecting for the products in tonight’s rotation.',
    decidesAlone: ['Who goes in the pipeline', 'Drafting pitches'],
    needsYou: ['Sending any pitch (to an address you confirmed)', 'Pricing or terms offered to a prospect'],
    produces: ['A report', 'Pipeline entries with sources', 'Pitch drafts'],
  },
  {
    key: 'data', name: 'Data', title: 'Head of Data', reportsTo: 'You', group: 'execs',
    purpose: 'Turns “unknown” into real numbers, straight from your products’ own databases.',
    duties: ['Read each product’s database (read-only) and compute the core numbers every night: users, sign-ups, activity, key actions, paying users', 'Answer any question with SQL, checked before it runs', 'Find and flag data-quality problems: duplicates, test rows, gaps', 'Feed real numbers to every exec, the goals and the brief'],
    when: 'Every night for each connected product; whenever anyone asks a numbers question.',
    decidesAlone: ['Which queries to run', 'How to define a metric (and it says how)'],
    needsYou: ['A read-only database login for each product', 'Anything that would need write access — never'],
    produces: ['Real metrics', 'Analyses', 'Data-quality notes'],
  },

  // ── teams under the execs ──
  {
    key: 'qa', name: 'QA', title: 'Quality lead', reportsTo: 'CTO', group: 'teams',
    purpose: 'Finds errors and bugs before customers do.',
    duties: ['Check each product’s live pages every night (code, not AI): status, errors on the page, speed, titles', 'File failures as issues; close them when the page recovers', 'Review risky changes (auth, payments, migrations) and note what to test', 'Hand critical issues to the CTO'],
    when: 'Every night, first thing.',
    decidesAlone: ['Filing and closing issues', 'Severity'],
    needsYou: ['Nothing, except deciding fixes with the CTO'],
    produces: ['Live checks', 'Issues', 'A report'],
  },
  {
    key: 'cx', name: 'Customer team', title: 'Customer team lead', reportsTo: 'Chief of Staff', group: 'teams',
    purpose: 'Keeps you close to customers and makes sure what they say gets acted on.',
    duties: ['Draft check-ins, interview invites and win-backs to people you added', 'Turn conversations you paste into pains, verbatim quotes, bugs and requests', 'Route bugs to QA/CTO, requests to the CPO, customer words to the CMO'],
    when: 'Every night for products with customers; whenever you paste a conversation.',
    decidesAlone: ['Drafting and routing'],
    needsYou: ['Every email before it is sent', 'Who is on the customer list'],
    produces: ['Email drafts', 'Customer insights', 'Issues and tasks'],
  },

  {
    key: 'support', name: 'Support', title: 'Support', reportsTo: 'Customer team', group: 'teams',
    purpose: 'Reads customer emails, sorts them and drafts replies for you to send from your own mail app.',
    duties: ['Sort each customer email you paste or it reads from the inbox you connected: what it is about, how urgent, whether it asks about personal data', 'Draft a short reply; code removes outside links, other people’s addresses and phone numbers, and adds a line saying AI drafted it', 'Mark a message that tries to instruct the AI, when code or the model spots it'],
    when: 'After you connect an inbox or paste an email; on nights the shift runs in full, and every 15 minutes while an inbox is connected and MarkOS runs.',
    decidesAlone: ['Sorting'],
    needsYou: ['Every reply: you send it from your own mail app', 'Refunds, account changes and anything about personal data'],
    produces: ['Sorted messages', 'Reply drafts'],
  },

  {
    key: 'platform', name: 'Platform', title: 'Platform team', reportsTo: 'CTO', group: 'teams',
    purpose: 'Keeps MarkOS itself working well — the system the whole team runs on.',
    duties: ['Watch MarkOS’s own records every night: failed tasks, AI errors, slow or wasted calls, stuck work, guardrails that keep tripping', 'Read MarkOS’s code (read-only) to find the cause', 'Propose precise fixes and improvements, ranked by impact'],
    when: 'Every night, once.',
    decidesAlone: ['What to investigate'],
    needsYou: ['Every change to MarkOS — you (or Claude Code) make it'],
    produces: ['A health report', 'Fix proposals'],
  },

  // ── the marketing team, under the CMO ──
  ...[
    ['research', 'REX', 'Market research', 'Reads your site and searches the live web: competitors, pricing, pains, where your audience gathers — every claim sourced.'],
    ['strategy', 'SAGE', 'Strategy', 'Positioning, audience, voice, channels, hero move and a 90-day plan — paused until you approve it.'],
    ['content', 'NOVA', 'Content', 'A dated content calendar, ready to post, in your approved voice.'],
    ['search', 'QUINN', 'Search & AI answers', 'Real search phrases and questions; how to show up in Google and in AI assistants’ answers.'],
    ['distribution', 'REACH', 'Distribution', 'Real communities, creators, publications and podcasts — each with a source — and outreach drafts.'],
    ['creative', 'PIXEL', 'Creative', 'A visual system from your brand colours, and image prompts for the posts.'],
    ['pr', 'ECHO', 'PR & launch', 'Launch story and press release, when you’re announcing a launch.'],
    ['ads', 'MAX', 'Paid ads', 'Ad campaign drafts within your budget — nothing is ever spent.'],
    ['investor', 'IVY', 'Fundraising', 'Sourced investor targets and narrative, when you’re raising.'],
    ['director', 'ARIA', 'Review', 'Reviews every draft against your strategy, voice and rules, and sends back what must change.'],
    ['review', 'PULSE', 'Weekly review', 'Reviews real activity and your numbers; proposes strategy changes for you to approve.'],
  ].map(([key, name, title, purpose]): Role => ({
    key, name, title, reportsTo: 'CMO', group: 'marketing', purpose,
    duties: [], when: '', decidesAlone: [], needsYou: [], produces: [],
  })),
]

// What each agent can actually do — its tools and its actions — kept next to
// the roles so the Team page shows the truth. (Tools match roster.ts: web for
// web search, repo for read-only repo access.)
export const CAPABILITIES: Record<string, { tools: string[]; actions: string[] }> = {
  gate: {
    tools: ['The draft, the product’s public facts and your house rules (no web, no files, no database)'],
    actions: ['Check drafts', 'Ask the writer for one revision'],
  },
  chief_of_staff: {
    tools: ['Every report and task', 'Code-counted analytics'],
    actions: ['Route your instructions to the right execs', 'Answer questions about MarkOS’s own records', 'Write the morning brief'],
  },

  cmo: { tools: ['Live web search', 'The marketing team (10 agents)'], actions: ['Run marketing agents', 'Take on tasks', 'Hand work to teammates', 'Ask teammates', 'Draft posts for your approval'] },
  cfo: { tools: ['Live web search', 'Read-only access to every repo (pricing code)', 'Your entered numbers'], actions: ['Take on tasks', 'Hand work to teammates', 'Ask teammates'] },
  cpo: { tools: ['Read-only repo access', 'Git history'], actions: ['Take on tasks', 'Hand launch-worthy work to the CMO', 'Ask teammates'] },
  cto: { tools: ['Read-only repo access', 'Git history', 'QA’s issues'], actions: ['Take on tasks', 'Propose fixes', 'Ask teammates'] },
  sales: { tools: ['Live web search', 'The pipeline'], actions: ['Find prospects (each with a source)', 'Draft pitches for your approval', 'Take on tasks', 'Ask teammates'] },
  data: { tools: ['Read-only SQL on each connected product database', 'Schema discovery'], actions: ['Compute and save real metrics', 'Answer numbers questions', 'Flag data-quality problems', 'Take on tasks', 'Ask teammates'] },
  platform: { tools: ['MarkOS’s own records (calls, tasks, nights)', 'Read-only repo access to MarkOS'], actions: ['Find failures and waste in MarkOS', 'Propose fixes', 'Take on tasks', 'Ask teammates'] },
  qa: { tools: ['Live page checks (code)', 'Read-only repo access', 'Live web'], actions: ['File and close issues', 'Hand critical bugs to the CTO', 'Take on tasks', 'Ask teammates'] },
  support: { tools: ['Customer emails you paste or the inbox you connected (read-only)', 'The product’s public facts'], actions: ['Sort messages', 'Draft replies for you to send from your own mail app'] },
  cx: { tools: ['Your customer list', 'Conversations you paste'], actions: ['Draft emails for your approval', 'File bugs, route requests to CPO/CMO', 'Take on tasks', 'Ask teammates'] },
}
