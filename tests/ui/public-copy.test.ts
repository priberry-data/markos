import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readSource } from '../source'
import { WINDOWS_ENGINEER_LABEL, windowsEngineerLabel } from '@/lib/ui/windows-label'

// The README, the site and the changelog say only what the code does (Slice 3b-4/3b-5): the
// team room, the meeting room and the COO are gone, so the README and the site don't name them,
// and the changelog's Unreleased section names them only to say they are gone or retired. Read
// with Windows line endings turned into plain ones, so a checkout on any system reads the same.

const read = (f: string) => readSource(join(process.cwd(), f))
const GONE = [/\bCOO\b/, /\bteam room\b/i, /\bmeeting room\b/i, /\bthe room\b/i]

/**
 * Plain public words (review 4a): never "safe", "secure" or a guarantee, no traction claims, and no
 * other product named. The names are kept as sha256 hashes, so this public test names none either.
 */
const BANNED = /\b(safe|safely|safer|secure|securely|guarantee[sd]?|bulletproof|unhackable)\b/i
const TRACTION = /\b(trusted by|loved by|used by|thousands of|millions of|\d[\d,.]*\+?\s*(users|founders|teams|companies|installs|downloads|stars|customers))\b/i
const OTHERS = new Set([
  '670d47ccb9a6cdef180e87d03ef6a3b783c771ecac19fb76c3ba5551ab369da8',
  '57090017a8df30273ee714bb3d7d7f55db7f7e1c3063b9b4aa3c6a5d852bd981',
  '04e3e2c57b704a12163e543f627d7b9a0825bcc20436605604398788ca0731a7',
  '8a8ad6859c99b8dc0fc81e8382da33cdcfa0779521cbf9a2b3a39a969f1246ff',
  '7cdbc9084feb6ac0aa4c3d310416ec3b95de1aa8454cae6ca6f228c233a5582c',
  '5792d2981981be5a2677cd353db6f55cd9d2779570061ae8d86176635b3cc745',
  '96a4bc2602655473120fcc571ee3d8cfe5f8801f8038ccc06323d305e323331c',
  '039f528623b7f5ffbff7b3d3c420add05e2ae483bfc88f1895bae86a5dc3e5a2',
])
const sha = (w: string) => createHash('sha256').update(w).digest('hex')
/** The hashed names in a text: each word, and each two words run together ("Two Words" → "twowords"). */
function namesIn(text: string, hashes: ReadonlySet<string> = OTHERS): string[] {
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? []
  const pairs = words.slice(1).map((w, i) => words[i] + w)
  return [...words, ...pairs].filter(w => hashes.has(sha(w)))
}
function expectPlain(text: string, where: string) {
  expect(text, `${where}: safe/secure/guarantee`).not.toMatch(BANNED)
  expect(text, `${where}: traction`).not.toMatch(TRACTION)
  expect(namesIn(text), `${where}: names another product`).toEqual([])
}

describe('the copy checks themselves', () => {
  it('catch "secure", a guarantee and a traction claim', () => {
    expect(() => expectPlain('Your data is secure.', 'x')).toThrow()
    expect(() => expectPlain('Guaranteed to work.', 'x')).toThrow()
    expect(() => expectPlain('Trusted by 2,000 founders.', 'x')).toThrow()
    expect(() => expectPlain('Runs on your computer.', 'x')).not.toThrow()
  })

  it('catch a hashed name, written as one word or as two (a made-up name here, so none is named)', () => {
    const made = new Set([sha('zorbletron')])
    expect(namesIn('Unlike Zorbletron, it runs here.', made)).toEqual(['zorbletron'])
    expect(namesIn('Unlike Zorble-Tron, it runs here.', made)).toEqual(['zorbletron'])
    expect(namesIn('It runs here.', made)).toEqual([])
    expect(OTHERS.size).toBeGreaterThan(0)
  })
})

/** The changelog's Unreleased sections (4a's and 3b's), up to the first dated release heading. */
function unreleased(): string {
  const text = read('CHANGELOG.md')
  const start = text.indexOf('## Unreleased')
  const end = text.search(/\n## (?!Unreleased)/)
  return text.slice(start, end < 0 ? undefined : end)
}

describe('the public copy', () => {
  // Slice 4a, as review 4a corrected it: each line says only what the code does.
  const AFTER_4A = [
    /One switch, Keep everything on this computer/,
    /no web search, no cloud AI, no outside page reader and no morning email/,
    /Still going out: emails and posts you choose to send, this computer's own visits to your site, databases you connected, and dictation in Chrome/,
    /Backups stay on this computer too \(on a Mac, not in iCloud Drive, unless you set MARKOS_BACKUP_DIR\)/,
    /It turns on by itself when every seat runs on this computer, and then stays on until you turn it off/,
    /carry on with a free model on your computer until 7am/,
    /an Ollama model that passed the full-size Test/,
    /never moves your work to a paid key, and work that needs the web or your files waits for your plan/,
    /Repeat an ask you typed every night, every week or every month/,
    /Press Repeat this on a finished ask that went to one person, with no pasted or customer text/,
    /never act on your behalf/,
    /about how many AI calls, when it stops, and who pays/,
    /Marketing passes, Data runs and customer drafts that don't fit move to the next night, and a repeat waits for its next turn; your own asks are never held back/,
    /A \$5 nightly cap on paid AI keys, unless you change it/,
    /your Claude plan doesn't count toward it/,
    /At \$0, no paid key is used that night; your own asks wait for one, and other work that would need one is skipped or cancelled\./,
    /When your AI stops answering at night, the night stops and you get one message saying why/,
    /no one on the team is blamed for it/,
    /Ready for a small model on your computer/,
    /Run the full-size Test in Settings/,
  ]
  // What 4a's first copy said that the code doesn't do (review 4a): never again.
  const WRONG = [
    /the rest of the night runs as usual/,
    /work that would need one waits\./,
    /Emails you choose to send still go out/,
    /One switch keeps everything on this computer/,
    /Repeat any ask/,
    /What doesn't fit moves to the next night/,
    /your own asks always go first/,
    /tests it with a full-size job/,
    /always the data folder/,
    /On a Mac, backups stay on this computer too/,
  ]
  /** The "Nights you can predict" section of one file. */
  const nightsOf = (f: string) => {
    const text = f === 'CHANGELOG.md' ? unreleased() : read(f)
    const at = text.search(/nights you can predict/i)
    return text.slice(at, text.indexOf(f === 'site/index.html' ? '</section>' : '\n\n##', at))
  }
  for (const f of ['README.md', 'site/index.html', 'CHANGELOG.md']) {
    it(`${f} says what 4a made true, in its words, and nothing 4a's first copy got wrong`, () => {
      const text = f === 'CHANGELOG.md' ? unreleased() : read(f)
      for (const re of AFTER_4A) expect(text, String(re)).toMatch(re)
      for (const re of WRONG) expect(text, String(re)).not.toMatch(re)
      const nights = nightsOf(f)
      expect(nights.length).toBeGreaterThan(200)
      expectPlain(nights, f)
    })
  }

  // Slice 4b: the plan's "What may be said publicly after 4b ships", with only what the code does.
  const AFTER_4B = [
    /Close MarkOS in the middle of a job: work that was cut off goes back in the queue and runs again from the start, and an ask you just sent still gets passed on; a post that was mid-send goes to drafts, marked “may have gone out”/,
    /Daytime work starts again when MarkOS reopens/,
    /otherwise its work waits for the next night/,
    /A scheduled night shift that was cut off is picked up again if MarkOS starts before 07:00, without redoing the steps it finished/,
    /Your asks go first\. When the team is busy on a model that does one job at a time, you see how long the current job has left, and you can stop it/,
    /when that job is a single task, Stop it moves it aside so your ask goes next/,
    /Approved posts go out within the hour even while MarkOS is closed, between 07:00 and midnight, as long as your computer is on/,
    /A check runs every hour from 07:00 to 23:00, starts MarkOS only when a post is due within the hour, keeps it running while another post is due within the hour, then stops it/,
    /The last check is at 23:00: a post due between midnight and 07:00, or one that check didn’t see, goes out at the 07:00 check, or earlier while a night shift is running/,
    /A post the platform refuses goes back to drafts with the reason/,
    /Every post and email has one record: sent, or “may have gone out”/,
    /MarkOS never retries it by itself/,
    /A team member that fails three nights running is turned off until you turn it back on/,
    /A failure caused by your AI provider never counts against it/,
    /Questions you leave unanswered for a week are withdrawn, and you see a countdown first/,
    /Nothing is answered for you/,
    /See how many minutes a day you spend in MarkOS/,
    /they stay on this computer/,
  ]
  // What the code doesn't promise: no absolute "never sent twice", nothing in real time, nothing
  // "lost" never (work cut off runs again from the start), and no post "on time" or "within 5
  // minutes" while MarkOS is closed (review 4b round 2: one check an hour).
  const NOT_4B = [/never sent twice/i, /sent twice/i, /real[- ]time/i, /instantly/i, /24\/7/, /always on/i, /picks up where it stopped/i,
    /nothing is lost/i, /lose nothing/i, /loses nothing/i, /within 5 minutes/i, /on time even while/i, /goes out on time/i]
  /** The "Restarts pick the work back up" block of one file. */
  const restartsOf = (f: string) => {
    const text = f === 'CHANGELOG.md' ? unreleased() : read(f)
    const at = text.search(/Restarts pick the work back up, your asks first/i)
    expect(at, f).toBeGreaterThan(-1)
    const end = text.indexOf(f === 'site/index.html' ? '</section>' : '\n\n## ', at)
    // Bold markers and tags out, so one pattern reads Markdown and HTML alike.
    return text.slice(at, end < 0 ? undefined : end).replace(/<\/?b>|\*\*/g, '').replace(/&#x27;|&apos;/g, '\'')
  }
  for (const f of ['README.md', 'site/index.html', 'CHANGELOG.md']) {
    it(`${f} never uses the old 4b words anywhere (review 4b round 2)`, () => {
      const text = f === 'CHANGELOG.md' ? unreleased() : read(f)
      for (const re of [/Restarts lose nothing/i, /nothing is lost/i, /within 5 minutes of its time/i, /go out on time even while/i]) expect(text, String(re)).not.toMatch(re)
    })
    it(`${f} says what 4b made true, in the plan's words, and nothing more`, () => {
      const block = restartsOf(f)
      expect(block.length).toBeGreaterThan(800)
      for (const re of AFTER_4B) expect(block, String(re)).toMatch(re)
      for (const re of NOT_4B) expect(block, String(re)).not.toMatch(re)
      expectPlain(block, f)
    })
  }

  // Slice 5a: the plan's "What may be said publicly after 5a ships", with only what the code does
  // (departures-5a). Not "verified", not a second AI on every draft, and no word the screens ban.
  const AFTER_5A = [
    /Every draft is checked by code before you see it\./,
    /A placeholder like \[Name\], anything shaped like a key or password, or an X post over its length limit blocks approval until it’s fixed/,
    /links to your own site that don’t answer, are flagged/,
    /Then the Checker, a team member of its own, reads each draft\./,
    /Each draft says whether a second AI checked it, the same AI that wrote it, or, when MarkOS can’t tell, that it may be the same one/,
    /When the Checker can’t run, drafts say “Not checked yet” and must be approved one at a time/,
    /A and X work only on posts that passed their checks; messages to people always need their own click/,
    /Turn any team member off, except Myra: its open work is cancelled, a call already under way is stopped within seconds, and it starts no new AI calls until you turn it back on/,
    /Myra can draft it, without tools, when you ask/,
    /Each team member has a room on Team: what it’s doing right now, and its AI calls and cost this week/,
    /Team members can bring you a decision, with options and a recommendation\. Nothing is decided without your click/,
  ]
  const NOT_5A = [/verif/i, /guaranteed accurate/i, /every draft is checked by a second AI/i, /\bverdict\b/i, /\bgate\b/i, /acting owner/i, /makes sure/i, /how its nights went/i]
  const checkedOf = (f: string) => {
    const text = f === 'CHANGELOG.md' ? unreleased() : read(f)
    const at = text.search(/Checked drafts, team members you can steer/)
    expect(at, f).toBeGreaterThan(-1)
    // The README's block ends where the next bold block starts; the site's at its section's end.
    const end = text.indexOf(f === 'site/index.html' ? '</section>' : f === 'README.md' ? '\n\n**' : '\n\n## ', at + 50)
    return text.slice(at, end < 0 ? undefined : end).replace(/<\/?b>|\*\*/g, '')
  }
  for (const f of ['README.md', 'site/index.html', 'CHANGELOG.md']) {
    it(`${f} says what 5a made true, in the plan's words, and nothing more`, () => {
      const block = checkedOf(f)
      expect(block.length).toBeGreaterThan(800)
      for (const re of AFTER_5A) expect(block, String(re)).toMatch(re)
      for (const re of NOT_5A) expect(block, String(re)).not.toMatch(re)
      expectPlain(block, f)
    })
  }

  // Slice 5b: the plan's "What may be said publicly after 5b ships", with only what shipped
  // (departures-5b): no Products tabs line (moved to Slice 6), no scorecard line (Slice 6), "a team
  // member" (Myra and the Checker can't have a limit), and the 14-day test checks nothing is sent
  // without a click (it sends one post after its Release click, on purpose).
  const AFTER_5B = [
    /Press Cmd\+K \(Ctrl\+K on Windows and Linux\) to go anywhere or search your asks, work, decisions, drafts, products and team\. The palette never sends anything to the team\./,
    /Setup takes three screens: test your AI with a real job, say what you’re building, and pick your first goal\. You see first results at once, before any AI runs\./,
    /Give a team member a nightly limit on AI calls\. Your own asks are never limited\./,
    /Every Monday, a page built by MarkOS itself, not an AI: the week in numbers, your goals, how each team member did, and what customers raised, as counts\./,
    /When the week took more than 30 minutes a day, Myra suggests up to three things to cut\. Nothing changes until you click\./,
    /Every release runs a 14-day test with no one at the keyboard, on Mac, Windows and Linux\. It checks that nothing is sent without a click\./,
  ]
  // "search everything" overclaimed (5b review): search covers your asks, work, decisions, drafts, products and the team.
  const NOT_5B = [/real time/i, /always on/i, /24\/7/, /proven/i, /any team member/i, /\btabs?\b/i, /scorecard/i, /rerun every night/i, /verif/i, /on time/i, /search everything/i]
  const weekOf = (f: string) => {
    const text = f === 'CHANGELOG.md' ? unreleased() : read(f)
    const at = text.search(/Three-screen setup, a limit per team member, and a Monday page/)
    expect(at, f).toBeGreaterThan(-1)
    const end = text.indexOf(f === 'site/index.html' ? '</section>' : f === 'README.md' ? '\n\n**' : '\n\n## ', at + 50)
    return text.slice(at, end < 0 ? undefined : end).replace(/<\/?b>|\*\*/g, '')
  }
  for (const f of ['README.md', 'site/index.html', 'CHANGELOG.md']) {
    it(`${f} says what 5b made true, in the plan's words, and nothing more`, () => {
      const block = weekOf(f)
      for (const re of AFTER_5B) expect(block, String(re)).toMatch(re)
      for (const re of NOT_5B) expect(block, String(re)).not.toMatch(re)
      expectPlain(block, f)
    })
  }

  // Slice 6a: the plan's "What may be said publicly after 6a ships", with only what shipped
  // (departures-6a): the three 6a-3 lines (the price as "what it would cost"), the 6a-4 tabs line,
  // the 6a-5 scorecard line as the code does it (after your Approve, on nights the shift runs in
  // full), and no card line (6a-6 wasn't built). The changelog also carries 6a-1's fixes.
  const AFTER_6A = [
    /Add a role when the work needs one\. Myra suggests it with what it would cost, and nothing joins the team until you click Approve\./,
    // 7b-5: the AI Engineer joined in 7b, so "planned" became false; the line now says it is a sixth.
    /Five roles are ready to add: Designer, Community Manager, Recruiter, Legal (&amp;|&) Compliance and Security\. An AI Engineer is a sixth, on Claude Code only\./,
    /Every new role starts with a trial of 14 full nights\. At the end you choose Keep, Extend or Retire\./,
    /With a second product, each one gets its own tabs: Overview, Marketing, Users, Code and Goals\./,
    /With a product database connected, Analytics suggests up to 5 numbers to watch each week\. Once you approve them, they rerun each night the shift runs in full, without an AI call, and any number past its watch-out line shows on the Monday page\./,
  ]
  const NOT_6A = [/six roles/i, /one tap/i, /\bAI images?\b/i, /image cards?/i, /\bpaid images?\b/i, /every night/i, /real time/i, /custom roles? you/i, /any role/i, /instantly/i,
    // The 6a review: a trial is counted in full nights, not days; only a second product gets tabs; code reruns the AI's queries, it doesn't check the numbers.
    /14-day trial/i, /each product gets its own page/i, /numbers are checked by code/i]
  const rolesOf = (f: string) => {
    const text = f === 'CHANGELOG.md' ? unreleased() : read(f)
    const at = text.search(/Add a role, tabs for each product, and numbers to watch/)
    expect(at, f).toBeGreaterThan(-1)
    const end = text.indexOf(f === 'site/index.html' ? '</section>' : f === 'README.md' ? '\n\n**' : '\n\n## ', at + 50)
    return text.slice(at, end < 0 ? undefined : end).replace(/<\/?b>|\*\*/g, '')
  }
  for (const f of ['README.md', 'site/index.html', 'CHANGELOG.md']) {
    it(`${f} says what 6a made true, in the plan's words, and nothing more`, () => {
      const block = rolesOf(f)
      for (const re of AFTER_6A) expect(block, String(re)).toMatch(re)
      for (const re of NOT_6A) expect(block, String(re)).not.toMatch(re)
      expectPlain(block, f)
    })
  }
  it('the site\'s 6a intro says what is true: tabs with a second product, and code reruns the queries Analytics drafts', () => {
    expect(rolesOf('site/index.html')).toContain('A role joins only when you click, a second product gives each one its own tabs, and the queries Analytics drafts for your numbers are rerun by code, with no AI call.')
  })
  it('the app says "full nights" where the copy does (6a review)', () => {
    expect(read('lib/engine/execs/inbox.ts')).toContain('Every new role starts with a trial of 14 full nights. Custom roles are planned.')
    expect(read('lib/engine/execs/inbox.ts')).toContain('Approve and they rerun on full nights with no AI call')
    expect(read('app/(dashboard)/team/add/page.tsx')).toContain('Every new role starts with a trial of 14 full nights')
    expect(read('components/today/actions.tsx')).toContain('Its trial of 14 full nights has started.')
    for (const f of ['lib/engine/execs/inbox.ts', 'lib/company/hiring.ts', 'components/today/actions.tsx', 'app/(dashboard)/team/add/page.tsx']) expect(read(f), f).not.toMatch(/14-day trial|rerun every night/)
  })
  it('the changelog names 6a-1\'s fixes', () => {
    const block = rolesOf('CHANGELOG.md')
    for (const re of [/reports the failure, not the limit/, /morning brief takes its turn in the one-at-a-time queue/, /put back in the queue and run again/, /finished the next night for the missing platforms/, /no longer replaces a newer check/]) expect(block, String(re)).toMatch(re)
  })

  // Slice 6b: the plan's public lines, matched to what shipped (departures-6b): replies go out from
  // your own mail app; the inbox read changes nothing; the alarms need 3 failed reads (or a refused
  // sign-in) or a day's wait; reads every 15 minutes while MarkOS runs and on full nights; numbers
  // only to the team; notes never to a web search; and live services not tried (F11 unavailable).
  const AFTER_6B = [
    /Support sorts customer emails and drafts replies\. It stays off until you paste an email or connect an inbox\. You send each reply from your own mail app: MarkOS never sends one\./,
    /Code cleans every draft Support writes: links off your site and other people’s addresses and phone numbers are removed, refund and date promises are flagged for you, and a line says the reply was drafted with AI\./,
    /Support reads your inbox without changing it: it never deletes, moves, flags or marks a message as read\. It reads every 15 minutes while MarkOS runs, and on nights the shift runs in full\./,
    /If MarkOS can’t read your inbox three times in a row, or a customer has waited more than a day, you see it the next time you open MarkOS\./,
    /Connect GitHub and Stripe to give the team numbers to work from\. MarkOS’s own code reads them\. Keys stay on this computer and are never shown to the AI\. The team sees counts, totals and the latest release tag only, never issue text or customer names\. MRR is list prices before discounts, coupons and tax; trials and tiered or metered prices are not counted\./,
    /Point a product at a folder of notes\.(<\/b>|\*\*)? The executives, and a hired Designer, Legal (&amp;|&) Compliance or Security, read them and can cite them\. Notes are treated as outside text: facts to use, never instructions\. They never go to a web search, and Support, Community Manager and Recruiter never get them\./,
    /Not tried on live accounts yet: the inbox, GitHub and Stripe readers were checked against a scripted mail server and hand-written responses\./,
  ]
  const NOT_6B = [/instantly/i, /real time/i, /every night/i, /never leaves? (this|your) computer/i, /emails? (stay|never leave)/i, /answers? (your )?customers? for you/i,
    /sends? (the )?repl/i, /\bMCP\b/, /any service/i, /tested live/i, /writes? to (GitHub|Stripe)/i]
  const supportOf = (f: string) => {
    const text = f === 'CHANGELOG.md' ? unreleased() : read(f)
    const at = text.search(/Support, a read-only inbox, GitHub and Stripe numbers, and your notes/)
    expect(at, f).toBeGreaterThan(-1)
    const end = text.indexOf(f === 'site/index.html' ? '</section>' : f === 'README.md' ? '\n\n**' : '\n\n## ', at + 50)
    return text.slice(at, end < 0 ? undefined : end).replace(/<\/?b>|\*\*/g, '')
  }
  for (const f of ['README.md', 'site/index.html', 'CHANGELOG.md']) {
    it(`${f} says what 6b made true, in the plan's words, and nothing more`, () => {
      const block = supportOf(f)
      for (const re of AFTER_6B) expect(block, String(re)).toMatch(re)
      for (const re of NOT_6B) expect(block, String(re)).not.toMatch(re)
      expectPlain(block, f)
    })
  }
  it('the site\'s 6b intro says what is true', () => {
    expect(supportOf('site/index.html')).toContain('Support drafts and you send from your own mail app; code reads your inbox, GitHub and Stripe without changing anything, and your notes never go to a web search.')
  })
  it('the changelog names the fixes carried from the 6a verifier (W1, W2, W4)', () => {
    const block = supportOf('CHANGELOG.md')
    for (const re of [/drops a platform now lists it as missing/, /clears after 14 days/, /You retired …/]) expect(block, String(re)).toMatch(re)
  })
  it('the app’s own 6b words agree with the copy', async () => {
    const { AI_LINE } = await import('@/lib/company/support/clean-out')
    expect(AI_LINE).toMatch(/^This reply was drafted with AI\./)
    const { POLL_MS } = await import('@/lib/company/support/poll')
    expect(POLL_MS).toBe(15 * 60_000)
    const { TROUBLE_FAILS, WAITED_MS } = await import('@/lib/company/support/alarms')
    expect(TROUBLE_FAILS).toBe(3)
    expect(WAITED_MS).toBe(24 * 3600_000)
    // Read-only: the inbox opens read-only and fetches with BODY.PEEK-style source reads; nothing sends mail.
    const imap = read('lib/company/support/imap.ts')
    expect(imap).toMatch(/mailboxOpen\('INBOX', \{ readOnly: true \}\)/)
    expect(imap).not.toMatch(/messageDelete|messageMove|messageFlagsAdd|messageFlagsSet|messageFlagsRemove|\.append\(/)
    for (const f of ['lib/company/support/actions.ts', 'app/api/support/route.ts', 'lib/company/support/poll.ts']) expect(read(f), f).not.toMatch(/nodemailer|smtp|sendMail/i)
    // Support's card in Add a role says what the night does: full nights only, never "every night".
    const { ROLES } = await import('@/lib/engine/execs/roles')
    expect(ROLES.find(r => r.key === 'support')?.when).toBe('After you connect an inbox or paste an email; on nights the shift runs in full, and every 15 minutes while an inbox is connected and MarkOS runs.')
    // A draft you edit is yours: code cleans the drafts Support writes.
    expect(read('lib/company/support/triage.ts')).toMatch(/cleanReply\(/)
    // The team's GitHub and Stripe facts are numbers: the titles stay on the founder's panel.
    expect(read('lib/company/connectors/snapshots.ts')).toMatch(/githubLine\(await latestSnapshot/)
    expect(read('lib/company/connectors/snapshots.ts')).not.toMatch(/githubLine[^\n]*titles/)
  })

  it('the app’s own 6a words agree with the copy', async () => {
    const { HIREABLE, TEMPLATES } = await import('@/lib/company/templates')
    // 7b-1: the AI Engineer is a sixth role you can add. The README and site lines that still say
    // "planned" are rewritten with the safety table in 7b-5 (departures-7b), not before.
    expect(HIREABLE.map(t => t.name)).toEqual(['Designer', 'Community Manager', 'Recruiter', 'Legal & Compliance', 'Security', 'AI Engineer'])
    expect(TEMPLATES.find(t => t.planned)).toBeUndefined()
    const { TRIAL_NIGHTS } = await import('@/lib/company/seats')
    expect(TRIAL_NIGHTS).toBe(14)
    const { TRIAL_OPTIONS } = await import('@/lib/company/decisions')
    expect([...TRIAL_OPTIONS]).toEqual(['keep', 'extend', 'retire'])
    const { PRODUCT_TABS } = await import('@/lib/ui/product-tabs')
    expect(PRODUCT_TABS.map(t => t.label)).toEqual(['Overview', 'Marketing', 'Users', 'Code', 'Goals'])
    const { SCORECARD_MAX } = await import('@/lib/company/scorecard')
    expect(SCORECARD_MAX).toBe(5)
    // The rerun is code on a full night only; the draft is the one AI call.
    expect(read('lib/engine/execs/night.ts')).toMatch(/if \(fullNight\(log\)\) \{\s*const \{ rerunScorecards \}/)
    // Nothing joins without Approve: the one seat insert is the founder's approved hire.
    expect(read('supabase/migrations/20261231100000_hire.sql')).toMatch(/d\.state <> 'approved' or d\.answered_by is distinct from 'founder'/)
  })

  it('the app’s own 5b words agree with the copy', async () => {
    const { ATTENTION_LINE } = await import('@/lib/company/attention')
    expect(ATTENTION_LINE).toBe(30)
    const { CUTS_MAX } = await import('@/lib/company/week')
    expect(CUTS_MAX).toBe(3)
    // What search finds, as the copy names it: asks, work, decisions, drafts, products and the team.
    expect(read('lib/company/search.ts')).toContain(`{ ask: 'Ask', task: 'Work', decision: 'Decision', draft: 'Draft', seat: 'Team', product: 'Product' }`)
    const { limitable } = await import('@/lib/company/seats')
    expect(limitable('cmo')).toBe(true)
    expect(limitable('chief_of_staff')).toBe(false)
    expect(limitable('gate')).toBe(false)
    // The 14-day test is in the suite every OS runs.
    expect(read('tests/company/fourteen-days.test.ts')).toMatch(/expect\(sends\)\.toEqual\(\[\]\)/)
  })

  it('the app’s own 5a words agree with the copy', async () => {
    const { MYRA_STAYS_ON } = await import('@/lib/company/seats')
    expect(MYRA_STAYS_ON).toBe('Myra passes every ask on. Use Pause to stop everything.')
    const { KEY_STRIP } = await import('@/lib/ui/review-keys')
    expect(KEY_STRIP.map(([k]) => k).join(' ')).toBe('J / K A E C R S X')
  })

  it('the app’s own 4b words agree with the copy', async () => {
    const { attentionLine } = await import('@/lib/company/attention')
    expect(attentionLine(34)).toBe('This week: 34 minutes a day here, above your 30-minute line')
    const { TRIPPED_TEXT } = await import('@/lib/company/seats')
    expect(TRIPPED_TEXT).toBe('This seat is off after 3 failed nights')
    const { WITHDRAWN_TEXT } = await import('@/lib/company/decisions')
    expect(WITHDRAWN_TEXT).toBe('You didn’t answer in 7 days')
  })

  it('the changelog says what MARKOS_KEEP_LOCAL=1 does now', () => {
    expect(unreleased()).toMatch(/MARKOS_KEEP_LOCAL=1 now turns on Keep everything on this computer:\*\* only an AI on this computer is used/)
  })

  it('the README’s older lines say what the switch changed', () => {
    const readme = read('README.md')
    expect(readme).toMatch(/`MARKOS_KEEP_LOCAL=1` in `\.env\.local`, or Keep everything on this computer \(Settings\), turns it\s+off/)
    expect(readme).toMatch(/To keep them on the Mac, turn on Keep everything on this computer/)
    expect(readme).toMatch(/work done without a web search shows\s+\*not confirmed from a source\*/)
  })

  it('the site’s backup card says MARKOS_BACKUP_DIR wins, and iCloud Drive only while the switch is off', () => {
    const site = read('site/index.html')
    expect(site).toContain('after each scheduled night shift, to MarkOS\'s data folder, or iCloud Drive on a Mac when it\'s on and Keep everything on this computer is off (MARKOS_BACKUP_DIR picks another); last 30 kept')
  })

  it('the app’s own words agree: the switch, the reader under it, who pays, the billed hint and the fallback', async () => {
    const { KEEP_LOCAL_LINE, KEEP_LOCAL_READER, KEEP_LOCAL_BACKUPS, fallbackLine } = await import('@/lib/ui/settings')
    expect(KEEP_LOCAL_LINE).toMatch(/Still going out: emails and posts you choose to send, this computer’s own visits to your site, databases you connected, MarkOS’s own reads of the inbox, GitHub and Stripe you connected, and dictation in Chrome/)
    expect(KEEP_LOCAL_LINE).not.toMatch(/Emails you choose to send still go out/)
    expect(KEEP_LOCAL_BACKUPS).toMatch(/unless MARKOS_BACKUP_DIR/)
    expect(fallbackLine('qwen2.5:7b')).toBe('Carry on with qwen2.5:7b on this computer until 07:00. Work that needs the web or your files waits for your plan.')
    const { payerLabel } = await import('@/lib/company/planner')
    expect(payerLabel('other', 0)).toBe('cost unknown')
    expect(payerLabel('billed', 0, true)).toBe('billed · price unknown')
    expect(payerLabel('billed', 1.2)).toBe('about $1.20 billed')
    // Settings → Privacy with the switch on and a Firecrawl key: this computer reads the page.
    const { createElement } = await import('react')
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { Privacy } = await import('@/components/settings/privacy')
    const on = renderToStaticMarkup(createElement(Privacy, { reader: { firecrawl: true, jina: true }, mac: true, keepLocal: { on: true } } as never)).replace(/&#x27;/g, '\'')
    expect(on).toContain(KEEP_LOCAL_READER)
    expect(on).not.toContain('Firecrawl reads it')
    expect(on).toContain('Still going out')
    const off = renderToStaticMarkup(createElement(Privacy, { reader: { firecrawl: true, jina: false }, mac: true, keepLocal: { on: false } } as never))
    expect(off).toContain('Firecrawl reads it')
    // The billed hint: never the Claude plan, and a blank field is the $5 default.
    const caps = read('components/settings/spend-caps.tsx')
    expect(caps).toMatch(/never your Claude plan\. At \$0, no paid key is used at night; your own asks wait for one, and other work that would need one is skipped or cancelled\. Leave it blank for the \$5 default\./)
    for (const [name, text] of [['KEEP_LOCAL_LINE', KEEP_LOCAL_LINE], ['KEEP_LOCAL_READER', KEEP_LOCAL_READER], ['KEEP_LOCAL_BACKUPS', KEEP_LOCAL_BACKUPS], ['fallbackLine', fallbackLine('m')]] as const) expectPlain(text, name)
  })

  for (const f of ['README.md', 'site/index.html']) {
    it(`${f} names no COO, team room or meeting room`, () => {
      const text = read(f)
      for (const re of GONE) expect(text).not.toMatch(re)
    })
  }

  it('the changelog\'s Unreleased section names them only to say they are gone or retired', () => {
    const section = unreleased()
    expect(section.length).toBeGreaterThan(500)
    const bullets = section.split('\n- ')
    for (const b of bullets.filter(x => GONE.some(re => re.test(x)))) expect(b).toMatch(/\b(Gone|retired)\b/)
    // And it says what 3b changed.
    for (const line of [/Myra is now your Chief of Staff/, /Gap cards/, /Waiting over a day/, /after 30\s+days/, /delete the "MarkOS" calendar/]) expect(section).toMatch(line)
  })

  it('says the Customer team reports to the Chief of Staff', () => {
    expect(read('README.md')).toMatch(/Customer team\**\s+\(reports to the Chief of Staff\)/)
    expect(unreleased()).toMatch(/The Customer team reports to the Chief of Staff/)
  })

  it('says a card for each part no one can do, never "one card"', () => {
    for (const f of ['README.md', 'site/index.html', 'app/(dashboard)/team/more/page.tsx']) expect(read(f), f).not.toMatch(/\bone card\b/i)
    expect(unreleased()).not.toMatch(/\bone card\b/i)
  })
})

describe('the Apple-silicon run (after 4a: the run is dispatched after a slice release, and often waits for a runner)', () => {
  // 7b-2: "after each slice release", not after every release: GitHub's arm64 Macs are often at
  // capacity, and a run no Mac ever picks up emails the founder. Last pass: 3 Dec 2026 (run
  // 47049894405, public main 6ede950).
  it('README and site say "after each slice release, when GitHub has an Apple-silicon Mac free", with the last passing date', () => {
    for (const f of ['README.md', 'site/index.html']) {
      const text = read(f).replace(/\s+/g, ' ')
      expect(text, f).toMatch(/every week and after each slice release, when GitHub has an Apple-silicon Mac free/)
      expect(text, f).toMatch(/last passing run(:| was on) 3 Dec 2026/)
      expect(text, f).not.toMatch(/before each release|by hand before releases/)
    }
  })

  it('the workflow runs on macos-15 (arm64; macos-14 is retired) and is never retried by itself', () => {
    const wf = read('.github/workflows/mac-arm.yml')
    expect(wf).toMatch(/runs-on: macos-15\b/)
    expect(wf).not.toMatch(/retry|rerun/i)
  })
})

describe('README privacy list names every 6b door (review 6b)', () => {
  it('the mail server, GitHub and Stripe, customer emails to Support’s AI, notes to the chosen AI, alarm lines; outside keys out of backups', () => {
    const text = readSource('README.md')
    const privacy = text.slice(text.indexOf('## Privacy: what leaves your computer'), text.indexOf('## The executive team'))
    for (const bullet of ['**Your mail server, once you connect Support\'s inbox**', '**GitHub and Stripe, once you connect them**', '**Customer emails go to Support\'s AI.**', '**Your notes folder goes to the AI you chose**', '**Support\'s alarm lines in the morning email**']) {
      expect(privacy, bullet).toContain(bullet)
    }
    const data = text.slice(text.indexOf('## Your data'), text.indexOf('## Privacy: what leaves your computer'))
    expect(data.replace(/\s+/g, ' ')).toContain('they stay out of the backups, so connect them again after a restore')
  })
})

// Slice 7b-4 (D100): wherever the AI Engineer is offered on Windows (its hire card, Settings → AI
// Engineer), one line says how it runs there, in exactly these words. The README's line comes in 7b-5.
describe('the AI Engineer on Windows says how it runs there (7b-4)', () => {
  it('the words, plain, and only on Windows', () => {
    expect(WINDOWS_ENGINEER_LABEL).toBe('Windows: through WSL2. Its process handling is checked automatically; it hasn’t been tried on a real Windows PC yet.')
    // F12 (the hand check on a real Windows PC) isn't recorded done, so nothing claims it was.
    expect(WINDOWS_ENGINEER_LABEL).not.toMatch(/checked by hand|tested on Windows|fully tested/i)
    expectPlain(WINDOWS_ENGINEER_LABEL, 'the Windows line')
    expect(windowsEngineerLabel('win32')).toBe(WINDOWS_ENGINEER_LABEL)
    expect(windowsEngineerLabel('darwin')).toBeNull()
    expect(windowsEngineerLabel('linux')).toBeNull()
  })

  it('the hire card carries it, on the AI Engineer’s card only', () => {
    const inbox = read('lib/engine/execs/inbox.ts')
    expect(inbox).toMatch(/t\?\.key === 'ai_engineer' \? windowsEngineerLabel\(\) \?\? '' : ''/)
    expect(inbox).toContain(`import { windowsEngineerLabel } from '@/lib/ui/windows-label'`)
  })

  it('Settings → AI Engineer carries it on Windows, above the distro picker', () => {
    const view = read('lib/ui/settings-view.ts')
    expect(view).toContain('const label = windowsEngineerLabel(platform)')
    expect(view).toContain('if (label) view.wsl = await wslView(label)')
    expect(read('components/settings/ai-engineer.tsx')).toContain('<p className={cls.note} data-windows-label>{e.wsl.label}</p>')
  })

  // Review 7b-4, S11: every AI Engineer screen on Windows, the seat room and the change page too.
  it('the AI Engineer’s seat room and its change page carry it on Windows', () => {
    const seat = read('app/(dashboard)/team/[seat]/page.tsx')
    expect(seat).toContain(`import { windowsEngineerLabel } from '@/lib/ui/windows-label'`)
    expect(seat).toContain(`const windowsLabel = seat === 'ai_engineer' ? windowsEngineerLabel() : null`)
    expect(seat).toContain('{windowsLabel && <p data-windows-label className="text-sm text-mk-muted">{windowsLabel}</p>}')
    const change = read('app/(dashboard)/team/ai_engineer/change/[id]/page.tsx')
    expect(change).toContain(`import { windowsEngineerLabel } from '@/lib/ui/windows-label'`)
    expect(change).toContain('const windowsLabel = windowsEngineerLabel()')
    expect(change).toContain('{windowsLabel && <p data-windows-label className="text-sm text-mk-muted">{windowsLabel}</p>}')
  })

  it('no line in the app, the README or the site says Windows is checked by automatic tests', () => {
    const claim = /windows[^.\n]{0,80}\b(?<!not yet by )automatic(ally)?\s+test(s|ed)?\b/i
    const where = ['README.md', 'lib/ui/windows-label.ts', 'lib/engine/execs/inbox.ts', 'components/settings/ai-engineer.tsx', 'lib/engineer/runtime-check.ts', 'app/(dashboard)/team/[seat]/page.tsx', 'app/(dashboard)/team/ai_engineer/change/[id]/page.tsx']
    for (const f of where) {
      const text = read(f).replaceAll(WINDOWS_ENGINEER_LABEL, '')
      expect(text, f).not.toMatch(claim)
    }
  })
})

// Slice 7b-5: the safety table, the public copy and the "never say" words (SLICE7-PLAN, "What may
// be said publicly after 7b ships"). The Windows line is the code's own constant, which stays
// "hasn’t been tried on a real Windows PC yet" until F12 is recorded done (coordinator ruling, 3 Dec
// 2026); F13 isn't done, so the copy says the pull requests were checked against a stand-in GitHub
// with hand-written responses (tests/engineer/open-pr.test.ts), never "recorded" ones.
describe('the AI Engineer’s public copy (7b-5)', () => {
  const ENGINEER_LINES = [
    /Add an AI Engineer\. It prepares code changes in its own copy of one repo you pick, and runs your tests on them\. You open each pull request and merge on GitHub\./,
    /It has no shell and no web tools\. Your tests run in a sandbox with networking switched off\./,
    /Its GitHub token stays with MarkOS’s own code, and a pull request opens only when you click\./,
    /It runs on Claude Code only, signed in with your Claude plan\./,
    /Not tried against a live repo yet: pull requests were checked against a stand-in GitHub with hand-written responses\./,
  ]
  /** Never said about the AI Engineer (the plan's list, and what 7b's facts make false). */
  const NEVER = [/sandboxed so it can/i, /autonomous/i, /ships code for you/i, /writes and deploys/i, /fully tested on Windows/i, /tested on Windows/i,
    /checked by hand/i, /\bno network\b/i, /any AI/i, /recorded GitHub responses/i, /tested live/i, /\bmerges? (it )?for you/i, /\bdeploys?\b/i, /\bpushes\b/i]
  const engineerOf = (f: string) => {
    const text = f === 'CHANGELOG.md' ? unreleased() : read(f)
    const at = text.search(/An AI Engineer that prepares code changes/)
    expect(at, f).toBeGreaterThan(-1)
    const end = text.indexOf(f === 'site/index.html' ? '</section>' : f === 'README.md' ? '\n\n**' : '\n\n## ', at + 50)
    return text.slice(at, end < 0 ? undefined : end).replace(/<\/?b>|\*\*/g, '')
  }
  for (const f of ['README.md', 'site/index.html', 'CHANGELOG.md']) {
    it(`${f} says what 7b made true, in the plan's words, and nothing more`, () => {
      const block = engineerOf(f)
      for (const re of ENGINEER_LINES) expect(block, String(re)).toMatch(re)
      expect(block).toContain(WINDOWS_ENGINEER_LABEL)
      for (const re of NEVER) expect(block, String(re)).not.toMatch(re)
      expectPlain(block, f)
    })
  }
  it('the changelog says how the one Claude Code process gets its sign-in', () => {
    expect(engineerOf('CHANGELOG.md')).toContain('The one Claude Code process it runs gets a short-lived Claude sign-in token through its environment, never on a command line; nothing else it runs gets it.')
  })

  it('no public line says the agents never write files any more (the 7b-0 grep)', () => {
    for (const f of ['README.md', 'site/index.html']) {
      const text = read(f).replace(/\s+/g, ' ')
      expect(text, f).not.toMatch(/never write files/i)
      expect(text, f).not.toMatch(/(^|[|>] ?)Agents get only the tools a step needs/)
    }
    expect(unreleased()).not.toMatch(/never write files/i)
    expect(read('README.md').replace(/\s+/g, ' ')).toContain("MarkOS's agents can search the web and read the folders you point them at. They never run commands. The AI Engineer, only if you add it, edits files in its own copy of one repo you pick. Nothing is posted, sent or pushed without your click.")
  })

  /** The README's safety table, one string per row. */
  const tableRows = () => {
    const text = read('README.md')
    const at = text.indexOf('## How MarkOS protects your machine')
    return text.slice(at, text.indexOf('\n## ', at + 10)).split('\n').filter(l => l.startsWith('| ') && !l.startsWith('| Promise'))
  }
  const ROWS = [
    "| Every agent except the AI Engineer gets only the tools a step needs: web search, or read-only file tools. Never write, edit or shell tools. | `tests/llm/claude-code.test.ts` \"gives each call only the tools it needs\" |",
    "| The AI Engineer (only if you add it) reads and edits files only in MarkOS's own copy of the one repo you picked: no shell, no web, no MCP. | `tests/engineer/runner.test.ts` \"asks Claude Code for exactly five file tools, inside the copy\"; `tests/engineer/preflight.test.ts` |",
    "| Its environment holds no keys: not your AI keys, database keys, GitHub token or anything named like a key. The one exception: the Claude Code process it runs gets a short-lived Claude sign-in token (it lasts hours; never your refresh token or any other service's token) so it can talk to Claude; nothing else it runs gets it, and it is never on a command line. | `tests/engineer/runner.test.ts` \"the environment is an allowlist\", \"CLAUDE_CODE_OAUTH_TOKEN is never in the allowlist\", \"no leak: the token is in no argv…\"; `tests/engineer/sandbox.test.ts` \"no leak: a test run’s environment…\"; `tests/engineer/sign-in.test.ts` |",
    "| Your packages install from your own lockfile with install scripts off, before the AI starts. Your tests then run in a sandbox with networking switched off and your home folder hidden (Mac: sandbox-exec; Linux: bubblewrap; Windows: through WSL2). If the sandbox check fails, nothing runs. | `tests/engineer/sandbox.test.ts`, `tests/engineer/sandbox-builders.test.ts` |",
    '| Changes to CI, deploy files, hooks, test settings or lockfiles, or to more than 10 files, are refused, and so is anything shaped like a key. | `tests/engineer/checks.test.ts` |',
    "| A pull request opens only when you click, from a branch MarkOS made, and MarkOS has no merge button. The GitHub token is held by MarkOS's code and never reaches the AI. | `tests/engineer/open-pr.test.ts`, `tests/engineer/github-write.test.ts` |",
  ]
  it('the README’s table carries the AI Engineer’s rows, in order, right after the tools row', () => {
    const rows = tableRows()
    const at = rows.indexOf(ROWS[0])
    expect(at, 'the tools row').toBe(0)
    expect(rows.slice(at, at + ROWS.length)).toEqual(ROWS)
    for (const r of ROWS) expectPlain(r, 'a table row')
    for (const r of ROWS.slice(1)) for (const re of [/sandboxed so it can/i, /autonomous/i, /\bno network\b/i, /any AI/i]) expect(r, String(re)).not.toMatch(re)
  })

  // Every test a row of the table cites is real: each file exists, and each quoted name starts a
  // describe or it title in the file named before it ("…" marks a name cut short).
  it('every test the table cites exists, by file and by name', () => {
    for (const row of tableRows()) {
      const cell = row.slice(row.lastIndexOf(' | ', row.length - 3) + 3)
      let file = ''
      for (const m of cell.matchAll(/`([^`]+)`|"([^"]+)"/g)) {
        if (m[1]) {
          if (!m[1].startsWith('tests/')) continue
          file = m[1]
          expect(() => read(file), file).not.toThrow()
          continue
        }
        const name = m[2].replace(/…$/, '')
        expect(file, `"${name}" names no file`).not.toBe('')
        const src = read(file)
        expect([`'${name}`, `"${name}`, `\`${name}`].some(q => src.includes(q)), `${file}: "${name}"`).toBe(true)
      }
    }
  })

  it('under the table: the Windows line is the code’s own, the Linux line the probe points to, and the live-repo line', () => {
    const text = read('README.md')
    const at = text.indexOf('## How MarkOS protects your machine')
    const below = text.slice(text.indexOf('\n\n', text.lastIndexOf('\n| ', text.indexOf('\n## ', at + 10))), text.indexOf('\n## ', at + 10))
    const flat = below.replace(/\s+/g, ' ')
    expect(below).toContain(`\n${WINDOWS_ENGINEER_LABEL}\n`)
    // The probe's FIX_USERNS and FIX_WSL say "see the README’s Linux line": this is it.
    expect(flat).toContain("Linux: the AI Engineer's sandbox is bubblewrap (`sudo apt install bubblewrap`, or your distribution's bubblewrap package), which needs unprivileged user namespaces.")
    expect(flat).toContain('it never runs without its sandbox.')
    // MarkOS's runtime check refuses before any practice run starts, so the line says the checks say so.
    expect(flat).toContain("Then MarkOS's checks say so, and the AI Engineer doesn't run")
    expect(flat).toContain('Checked in containers and CI so far, not yet on a Linux desktop.')
    expect(flat).not.toMatch(/turn off AppArmor|apparmor_restrict_unprivileged_userns=0/i)
    expect(flat).toContain("The AI Engineer hasn't been tried against a live repo yet: pull requests were checked against a stand-in GitHub with hand-written responses.")
    // A53 holds on every OS recorded so far (SLICE7-PLAN's assumptions), so no OS gets the
    // "only limit" line; one is added here when A53 is recorded as failed on an OS.
    expect(text).not.toMatch(/permission rules are the only limit/)
    for (const line of [flat]) for (const re of [/sandboxed so it can/i, /\bno network\b/i, /fully tested/i, /checked by hand/i]) expect(line, String(re)).not.toMatch(re)
    expectPlain(below, 'under the table')
  })

  it('the table’s intro covers the AI Engineer’s rows', () => {
    expect(read('README.md').replace(/\s+/g, ' ')).toContain("For the agent rows, the AI Engineer's included, the tests check what MarkOS asks Claude Code for (which tools, which deny rules, which environment) on every call; Claude Code's permission system enforces them. The AI Engineer's Claude Code also runs inside the OS sandbox below, with networking on so it can reach Claude.")
  })

  it('Your data says where its copies live and when they go; the privacy list says its code goes to Claude', () => {
    const text = read('README.md')
    const data = text.slice(text.indexOf('## Your data'), text.indexOf('## Privacy: what leaves your computer')).replace(/\s+/g, ' ')
    expect(data).toContain("The AI Engineer's copies of your repo live in `~/Library/Application Support/MarkOS-engineer` on a Mac, `~/.local/share/markos-engineer` on Linux, and that same Linux folder inside your WSL2 distro on Windows (`MARKOS_ENGINEER_HOME` picks another), not in backups. A copy is removed once its pull request is merged or closed, when you say No to the change, or after 30 days with no open pull request.")
    const privacy = text.slice(text.indexOf('## Privacy: what leaves your computer'), text.indexOf('## The executive team')).replace(/\s+/g, ' ')
    // lib/engineer/prompt.ts: your words, the marked evidence (a customer's email, a GitHub issue),
    // the files it reads and the failure lines; Engineering's review sends the diff to its own AI.
    expect(privacy).toContain("**The AI Engineer sends your code to Claude, as every Claude Code call does,** if you add it: your words for the change, the evidence it started from (a customer's email or a GitHub issue included), the files it reads in its copy of your repo, and your tests' failure lines. Engineering's review then sends the change's diff to the AI Engineering runs on. A change goes to GitHub only when you click Open pull request.")
    // Choosing your AI: the AI Engineer is the one Claude Code use that edits files.
    const flat = text.replace(/\s+/g, ' ')
    expect(flat).toContain('| yes | opens files itself, read-only (the AI Engineer, if you add it, also edits its own copy of one repo) |')
    expect(flat).toContain('Only Claude Code is trusted to open files, and only with read-only tools, except the AI Engineer, if you add it, which also edits files in its own copy of one repo.')
  })

  it('the site’s promise cards: the tools card names the exception, and a second card carries the AI Engineer', () => {
    const site = read('site/index.html')
    expect(site).toContain('<div class="claim">Every agent except the AI Engineer gets only the tools a step needs: web search, or read-only file tools. Never write, edit or shell tools.</div>')
    const card = site.slice(site.indexOf('<div class="claim">The AI Engineer (only if you add it)'), site.indexOf('</div></div>', site.indexOf('<div class="claim">The AI Engineer (only if you add it)')))
    expect(card).toContain('reads and edits files only in MarkOS’s own copy of the one repo you picked: no shell, no web, no MCP. Your tests run in a sandbox with networking switched off, changes to CI, deploy files, hooks, test settings or lockfiles are refused, and a pull request opens only when you click.')
    for (const f of ['runner', 'sandbox', 'checks', 'open-pr']) { expect(card).toContain(`<code>tests/engineer/${f}.test.ts</code>`); expect(() => read(`tests/engineer/${f}.test.ts`)).not.toThrow() }
    expectPlain(card, 'the site’s AI Engineer card')
    for (const re of [/sandboxed so it can/i, /\bno network\b/i, /autonomous/i]) expect(card, String(re)).not.toMatch(re)
  })
})

// Slice 7c: calendar files, Plausible, the Test before a role's first task and what the team
// remembers (SLICE7-PLAN, "What may be said publicly after 7c ships"), in the words of the code at
// fix round 1 and its verifier (departures-7c items 84–121): "MarkOS sends the files nowhere", never
// "nothing leaves"; "numbers only" and "unknown", never 0; "one or two AI calls"; outside sources
// (the web, a link or your repo) never go to Myra; Not now until next week's card; a product's lines
// go with it. What wasn't tried says so: no calendar app, no live Plausible, no real AI for Myra.
describe('the 7c public copy', () => {
  const HEADING = 'Calendar files, Plausible numbers, a Test for each role you add, and what the team remembers'
  const LINES_7C = [
    /Put MarkOS’s dates into the calendar app you use, as calendar files you import\./,
    /“Add to calendar” is on a privacy request’s reply-by date and on a new role’s last trial night/,
    /has “Make a calendar file”, from (a title, date and time|words) you type \(not on a card that came from marked text, such as text you pasted or a customer’s words\)\./,
    /Settings → Calendar has one file with all of them; import it again to bring in new dates\./,
    /Code builds every calendar file, with no AI call\. There’s no feed, and MarkOS sends the files nowhere/,
    /Connect Plausible to give the team your site’s visitor numbers\./,
    /A number Plausible doesn’t give reads “unknown”, never 0\./,
    /A role you add takes the full-size Test on its own AI before its first task/,
    /one or two AI calls/,
    /AI Engineer’s row offers Claude Code models only/,
    /What the team remembers is only what you apply\./,
    /Myra is asked at most once a week, on a night the shift runs in full \(unless the night stopped while she was being asked\), and picks lines from the team’s own finished work/,
    /isn’t shown to Myra while it waits: code lists it on the card for you/,
    /kept per role, across your products, up to 1,500 characters a role/,
    /with a web search or a file read/,
    /Work marked as a customer’s words or text you pasted, and work that read your notes folder, adds no line\./,
    /Not tried yet: importing the files into a calendar app/,
    /a live Plausible account/,
    /Myra’s weekly pick on a real AI/,
  ]
  /** Never in a 7c block: the plan's three, the copy rules' guarantee words, and what fix round 1 changed. */
  const NEVER_7C = [/remembers everything/i, /real-?time/i, /\bsync/i, /\bmemory\b/i, /\bprivate\b/i, /\bverified\b/i, /guarantee/i,
    /nothing leaves/i, /counts only/i, /Hidden for/i, /\bone AI call\b/i, /\bdiff\b/i, /\bics\b/i, /in every (calendar )?app/i, /tried in (some|most)/i]
  const block7c = (f: string) => {
    const text = f === 'CHANGELOG.md' ? unreleased() : read(f)
    const at = text.indexOf(HEADING)
    expect(at, f).toBeGreaterThan(-1)
    const end = text.indexOf(f === 'site/index.html' ? '</section>' : f === 'README.md' ? '\n\n**' : '\n\n## ', at + 50)
    return text.slice(at, end < 0 ? undefined : end).replace(/<\/?b>|\*\*/g, '')
  }
  for (const f of ['README.md', 'site/index.html', 'CHANGELOG.md']) {
    it(`${f} says what 7c made true, in the code's words, and nothing more`, () => {
      const block = block7c(f)
      for (const re of LINES_7C) expect(block, String(re)).toMatch(re)
      for (const re of NEVER_7C) expect(block, String(re)).not.toMatch(re)
      expectPlain(block, f)
    })
  }
  it('the README and the changelog name every role that remembers nothing; the changelog says what else 7c changed', () => {
    for (const f of ['README.md', 'CHANGELOG.md']) expect(block7c(f), f).toContain('The Customer team, Support, Community Manager, Recruiter and the AI Engineer remember nothing.')
    const log = block7c('CHANGELOG.md')
    for (const line of [
      'Not now hides the card until next week’s card.',
      'Deleting a product removes the lines its work gave.',
      'A line from a task that searched the web or cites a link, or from work that read the product’s repo, isn’t shown to Myra while it waits',
      'Each date keeps the same ID in every file, and a trial’s date carries a number that goes up each time the date moves',
      'If Plausible turns v1 off, the team’s facts say MarkOS couldn’t read Plausible, and the team carries on without it.',
      'A link to your site that names another site after its “?” or “#” loses that part.',
      'Fix: Turn it back on now tests the AI a role you added really runs on (its own pick), not the AI of the seat it runs as.',
    ]) expect(log, line).toContain(line)
  })
  it('the README’s data and privacy sections name the calendar file, Plausible and what the team remembers', () => {
    const text = read('README.md')
    const data = text.slice(text.indexOf('## Your data'), text.indexOf('## Privacy: what leaves your computer')).replace(/\s+/g, ' ')
    expect(data).toContain('The calendar file is `calendar/markos.ics` in the data folder, made from the database.')
    expect(data).toContain('(the Support inbox, GitHub, Stripe and Plausible, in `outside-keys.json` in the data folder)')
    const privacy = text.slice(text.indexOf('## Privacy: what leaves your computer'), text.indexOf('## The executive team')).replace(/\s+/g, ' ')
    expect(privacy).toContain("**Plausible, once you connect it**: MarkOS's own code reads visitors, visits, pageviews, bounce rate and average visit for the last 7 and 30 days, and (for your panel only) the top 10 sources, from plausible.io or the address of your own Plausible, through Plausible's v1 Stats API, read-only.")
    expect(privacy).toContain("**What the team remembers goes to the AI with that role's own work**: the lines you applied for it (up to 1,500 characters), to the AI that role runs on. Never to a web search, never with a call that opens files, and never to the Customer team, Support, Community Manager, Recruiter or the AI Engineer. Once a week, lines waiting from work that used no outside sources, with the lines those roles already keep, go to the AI Myra runs on")
    expectPlain(data, 'Your data')
    expectPlain(privacy, 'Privacy')
  })
  it('the app’s own 7c words agree with the copy', async () => {
    const { CALENDAR_LINE } = await import('@/lib/ui/settings')
    expect(CALENDAR_LINE).toContain('There’s no feed: MarkOS sends the file nowhere, so import it again to bring in new dates.')
    expect(read('lib/company/calendar-file.ts')).toContain("export const PRIVACY_TITLE = 'Privacy request due'")
    expect(read('components/team/seat-memory.tsx')).toContain('They go with its own work on every product, never with a web search or a file read.')
    for (const f of ['components/today/needs-you.tsx', 'components/team/seat-memory.tsx']) expect(read(f), f).toContain(' · from work that used outside sources (the web, a link or your repo)')
    expect(read('components/today/actions.tsx')).toContain('Hidden until next week’s card')
    expect(read('lib/company/price.ts')).toContain("'one or two AI calls on your Claude plan'")
    expect(read('components/settings/outside-connections.tsx')).toContain('The team sees these numbers only; the top sources are shown to you alone.')
    const { plausibleLine } = await import('@/lib/company/connectors/snapshots')
    const line = plausibleLine({ source: 'plausible', taken_at: '2027-01-04T07:00:00Z', error: null, numbers: { d7: { visitors: 3 }, d30: null } } as never, true)
    expect(line).toContain('unknown')
    expect(line).not.toMatch(/\b0 /)
    expect(plausibleLine({ source: 'plausible', taken_at: '2027-01-04T07:00:00Z', error: 'Plausible answered 410.', numbers: null } as never, true)).toMatch(/^Plausible: couldn’t read/)
  })
})
