# Changelog

## Unreleased: Calendar files, Plausible numbers, a Test for each role you add, and what the team remembers

- **Put MarkOS’s dates into the calendar app you use, as calendar files you import.** “Add to calendar” is on a privacy request’s reply-by date and on a new role’s last trial night. That night’s date is about: Away, Pause and nights the role is off move it. A card that asks you to book a meeting has “Make a calendar file”, from a title, date and time you type (not on a card that came from marked text, such as text you pasted or a customer’s words). Settings → Calendar has one file with all of them; import it again to bring in new dates.
- **Code builds every calendar file, with no AI call.** There’s no feed, and MarkOS sends the files nowhere: you import them. A privacy request’s date says only “Privacy request due”: never who sent it, their address or the subject. Each date keeps the same ID in every file, and a trial’s date carries a number that goes up each time the date moves.
- **Connect Plausible to give the team your site’s visitor numbers.** MarkOS’s own code reads visitors, visits, pageviews, bounce rate and average visit for the last 7 and 30 days. It reads only, from plausible.io or your own Plausible at a public https address. Analytics and Marketing get these numbers only; the top 10 sources are shown to you alone, in Analytics’ room. A number Plausible doesn’t give reads “unknown”, never 0. Any of the numbers can be watched on the scorecard.
- **Your Plausible key stays on this computer and is never shown to the AI.** MarkOS reads only the site you type, though a Plausible Stats API key can read every site on your account. It uses Plausible’s v1 Stats API, because the newer one can’t be read without sending a POST, and MarkOS’s connections only read. If Plausible turns v1 off, the team’s facts say MarkOS couldn’t read Plausible, and the team carries on without it.
- **A role you add takes the full-size Test on its own AI before its first task,** with a job the size of its own role, about a made-up product. The task says what the Test costs before it runs (one or two AI calls), and those calls count toward that role’s nightly limit. If it fails, the role doesn’t start its first task, and the task says why: pick another AI for it in Settings → Advanced, or give it an ask yourself to run the Test again. The AI Engineer has its practice run instead.
- **Pick the AI for each role you add in Settings → Advanced.** The AI Engineer’s row offers Claude Code models only.
- **What the team remembers is only what you apply.** A card in Needs you lists each line to add or remove and the work it came from, and nothing is kept until you click Apply. Not now hides the card until next week’s card.
- **Myra is asked at most once a week,** on a night the shift runs in full (unless the night stopped while she was being asked), and picks lines from the team’s own finished work. She picks and never rewrites, so you see the work’s own words. A line from a task that searched the web or cites a link, or from work that read the product’s repo, isn’t shown to Myra while it waits: code lists it on the card for you, labelled “from work that used outside sources”.
- **A role’s room lists the lines it keeps, each with Remove.** They are kept per role, across your products, up to 1,500 characters a role, and go with that role’s own work, never with a web search or a file read. Deleting a product removes the lines its work gave.
- **Work marked as a customer’s words or text you pasted, and work that read your notes folder, adds no line.** The Customer team, Support, Community Manager, Recruiter and the AI Engineer remember nothing.
- **Support’s reader catches more ways an email can hide text, so less hidden text reaches Support’s AI.** Fewer links to your own site are removed from its drafts: a sign-in word inside your site’s own name no longer removes the link. A link to your site that names another site after its “?” or “#” loses that part.
- **Fix:** Turn it back on now tests the AI a role you added really runs on (its own pick), not the AI of the seat it runs as.
- **Not tried yet:** importing the files into a calendar app (a reader in the tests reads every file back), a live Plausible account (checked against hand-written responses), or Myra’s weekly pick on a real AI (checked with a stand-in).

## Unreleased: An AI Engineer that prepares code changes

- **Add an AI Engineer.** It prepares code changes in its own copy of one repo you pick, and runs your tests on them. You open each pull request and merge on GitHub.
- **It has no shell and no web tools.** Your tests run in a sandbox with networking switched off.
- **Its GitHub token stays with MarkOS’s own code, and a pull request opens only when you click.**
- **It runs on Claude Code only,** signed in with your Claude plan. The one Claude Code process it runs gets a short-lived Claude sign-in token through its environment, never on a command line; nothing else it runs gets it.
- **Windows:** through WSL2. Its process handling is checked automatically; it hasn’t been tried on a real Windows PC yet.
- **Not tried against a live repo yet:** pull requests were checked against a stand-in GitHub with hand-written responses.
- **Fix:** a change to AI coding-agent settings or instructions is refused, at any depth and in any case: `.claude/` (settings and hooks), `.mcp.json`, other coding agents’ setting and rule folders, and instruction files such as `CLAUDE.md` and `AGENTS.md`. Your own coding agent runs or obeys these files, so the Engineer never changes them.

## Unreleased: Support, a read-only inbox, GitHub and Stripe numbers, and your notes

- **Support sorts customer emails and drafts replies.** It stays off until you paste an email or connect an inbox. You send each reply from your own mail app: MarkOS never sends one.
- **Code cleans every draft Support writes:** links off your site and other people’s addresses and phone numbers are removed, refund and date promises are flagged for you, and a line says the reply was drafted with AI. A message that tries to instruct the AI is marked when spotted.
- **Support reads your inbox without changing it:** it never deletes, moves, flags or marks a message as read. It reads every 15 minutes while MarkOS runs, and on nights the shift runs in full.
- **If MarkOS can’t read your inbox three times in a row, or a customer has waited more than a day, you see it the next time you open MarkOS.** Support’s room tells you when customer emails would go to an AI that isn’t on this computer.
- **Connect GitHub and Stripe to give the team numbers to work from.** MarkOS’s own code reads them. Keys stay on this computer and are never shown to the AI. The team sees counts, totals and the latest release tag only, never issue text or customer names. MRR is list prices before discounts, coupons and tax; trials and tiered or metered prices are not counted.
- **Point a product at a folder of notes.** The executives, and a hired Designer, Legal & Compliance or Security, read them and can cite them. Notes are treated as outside text: facts to use, never instructions. They never go to a web search, and Support, Community Manager and Recruiter never get them.
- **Not tried on live accounts yet:** the inbox, GitHub and Stripe readers were checked against a scripted mail server and hand-written responses.
- **Fixes:** a content revision that drops a platform now lists it as missing so the next night finishes it; the “nothing usable” marker for numbers to watch clears after 14 days so a new draft can follow; and a retired role’s skipped steps say “You retired …” in the night’s log instead of “You turned … off”.

## Unreleased: Add a role, tabs for each product, and numbers to watch

- **Add a role when the work needs one.** Myra suggests it with what it would cost, and nothing joins the team until you click Approve.
- **Five roles are ready to add:** Designer, Community Manager, Recruiter, Legal & Compliance and Security. An AI Engineer is a sixth, on Claude Code only.
- **Every new role starts with a trial of 14 full nights.** At the end you choose Keep, Extend or Retire.
- **With a second product, each one gets its own tabs:** Overview, Marketing, Users, Code and Goals.
- **With a product database connected, Analytics suggests up to 5 numbers to watch each week.** Once you approve them, they rerun each night the shift runs in full, without an AI call, and any number past its watch-out line shows on the Monday page.
- **Fixes:** when a content run hit a team member’s limit on one platform and really failed on another, it now reports the failure, not the limit; the morning brief takes its turn in the one-at-a-time queue, so it never runs alongside your ask on a model that does one job at a time; a task left running by an earlier night is put back in the queue and run again; a content calendar written only in part is finished the next night for the missing platforms instead of counting as done; and a check that finished after a draft’s words changed no longer replaces a newer check.

## Unreleased: Three-screen setup, a limit per team member, and a Monday page

- **Press Cmd+K (Ctrl+K on Windows and Linux) to go anywhere or search your asks, work, decisions, drafts, products and team.** The palette never sends anything to the team.
- **Setup takes three screens:** test your AI with a real job, say what you’re building, and pick your first goal. You see first results at once, before any AI runs.
- **Give a team member a nightly limit on AI calls.** Your own asks are never limited.
- **Every Monday, a page built by MarkOS itself, not an AI:** the week in numbers, your goals, how each team member did, and what customers raised, as counts.
- **When the week took more than 30 minutes a day, Myra suggests up to three things to cut.** Nothing changes until you click.
- **Every release runs a 14-day test with no one at the keyboard, on Mac, Windows and Linux.** It checks that nothing is sent without a click.

## Unreleased: Checked drafts, team members you can steer

- **Every draft is checked by code before you see it.** A placeholder like [Name], anything shaped like a key or password, or an X post over its length limit blocks approval until it’s fixed. Numbers MarkOS can’t find in what the team was given, and links to your own site that don’t answer, are flagged.
- **Then the Checker, a team member of its own, reads each draft.** Each draft says whether a second AI checked it, the same AI that wrote it, or, when MarkOS can’t tell, that it may be the same one. When the Checker can’t run, drafts say “Not checked yet” and must be approved one at a time. Only drafts that passed go in Approve all.
- **Review is one list across your products, and you can work it from the keyboard:** J and K move between drafts; A approves, E edits, C asks for changes, R rejects, S snoozes until tomorrow morning and X selects. A and X work only on posts that passed their checks; messages to people always need their own click. After A, Undo works while the post is still waiting to go out.
- **Turn any team member off, except Myra:** its open work is cancelled, a call already under way is stopped within seconds, and it starts no new AI calls until you turn it back on. Work that would go to it becomes a card, where Myra can draft it, without tools, when you ask. Restoring a backup doesn’t turn it back on. While Marketing is off, no launch starts.
- **Each team member has a room on Team:** what it’s doing right now, and its AI calls and cost this week. Team also shows who works for whom.
- **Team members can bring you a decision, with options and a recommendation.** Nothing is decided without your click.
- **A decision in the morning brief names the report, task or goal it follows from, with a link.** On a night when a customer’s words fed the brief, MarkOS asks once more using only the other inputs, so some decisions can still be approved with one click.

## Unreleased: Restarts pick the work back up, your asks first

- **Close MarkOS in the middle of a job:** work that was cut off goes back in the queue and runs again from the start, and an ask you just sent still gets passed on; a post that was mid-send goes to drafts, marked “may have gone out”. Daytime work starts again when MarkOS reopens. A scheduled night shift that was cut off is picked up again if MarkOS starts before 07:00, without redoing the steps it finished; otherwise its work waits for the next night.
- **Your asks go first.** When the team is busy on a model that does one job at a time, you see how long the current job has left, and you can stop it: when that job is a single task, Stop it moves it aside so your ask goes next.
- **Approved posts go out within the hour even while MarkOS is closed, between 07:00 and midnight, as long as your computer is on.** A check runs every hour from 07:00 to 23:00, starts MarkOS only when a post is due within the hour, keeps it running while another post is due within the hour, then stops it. The last check is at 23:00: a post due between midnight and 07:00, or one that check didn’t see, goes out at the 07:00 check, or earlier while a night shift is running.
- **Every post and email has one record: sent, or “may have gone out”.** When MarkOS can't tell whether a send went out, Needs you says so, and MarkOS never retries it by itself. A post the platform refuses goes back to drafts with the reason.
- **A team member that fails three nights running is turned off until you turn it back on.** A failure caused by your AI provider never counts against it. Turn it back on runs the full-size Test first. When one model's answers aren't usable, a card in Needs you asks you to try a larger model.
- **Questions you leave unanswered for a week are withdrawn, and you see a countdown first.** From day 4 the card says when, with Keep it for 7 more days, once. Nothing is answered for you.
- **See how many minutes a day you spend in MarkOS.** Only minutes while MarkOS is open and in use count, and they stay on this computer.
- **Changing the Customer team's AI provider in Settings now asks you to confirm first,** because customer emails go to that provider.

## Unreleased: nights you can predict, on any AI

- **One switch, Keep everything on this computer:** MarkOS then uses only an AI running on this computer, with no web search, no cloud AI, no outside page reader and no morning email. Still going out: emails and posts you choose to send, this computer's own visits to your site, databases you connected, and dictation in Chrome. Backups stay on this computer too (on a Mac, not in iCloud Drive, unless you set MARKOS_BACKUP_DIR). It turns on by itself when every seat runs on this computer, and then stays on until you turn it off.
- **When your Claude plan runs out at night, MarkOS can carry on with a free model on your computer until 7am:** an Ollama model that passed the full-size Test. It's off until you turn it on, it never moves your work to a paid key, and work that needs the web or your files waits for your plan.
- **Repeat an ask you typed every night, every week or every month.** Press Repeat this on a finished ask that went to one person, with no pasted or customer text. Repeats run in the night shift, inside the same limits, and never act on your behalf.
- **Before the night starts, see what it will do:** about how many AI calls, when it stops, and who pays. Marketing passes, Data runs and customer drafts that don't fit move to the next night, and a repeat waits for its next turn; your own asks are never held back.
- **A $5 nightly cap on paid AI keys, unless you change it.** It counts the calls whose price MarkOS knows (the night's 40-call cap covers the rest), and your Claude plan doesn't count toward it. At $0, no paid key is used that night; your own asks wait for one, and other work that would need one is skipped or cancelled.
- **When your AI stops answering at night, the night stops and you get one message saying why**; no one on the team is blamed for it.
- **Ready for a small model on your computer.** Run the full-size Test in Settings; if the model's answers aren't reliable, MarkOS asks it for simpler ones.
- **MARKOS_KEEP_LOCAL=1 now turns on Keep everything on this computer:** only an AI on this computer is used. Before, it only turned off the morning email.

## Unreleased: a calmer app, one place to look

- **Ask in plain words.** Your Chief of Staff passes it to the person who owns it, asks one
  question when it's unclear, and turns any part no one on the team can do into a card with
  your choices.
- **Gap cards.** When no one on the team can do part of an ask, that part becomes a card in
  Needs you with your choices, like doing it yourself or getting a draft checklist. The rest of
  the ask still runs.
- **Myra is now your Chief of Staff.** Her calendar seat and the COO are retired. Old work for
  them reads "Couldn't do it" with "This seat was retired", and their pages open the Chief of
  Staff's.
- **The Chief of Staff answers how much is stuck, overdue or waiting on you**, from MarkOS's own
  records.
- **The Customer team reports to the Chief of Staff.**
- **Customer conversations you paste are marked**, like text you paste into the Ask bar.
- **What happened on an ask** shows each step and each AI call. MarkOS removes keys, email
  addresses and phone numbers it recognises from these step records and deletes them after 30
  days.
- **Every ask ends Done, Needs you, or Couldn't do it.** Needs you and Couldn't do it say why.
- **Follow up in the same thread and it goes back to whoever did the last part, or MarkOS asks
  which one when several did.** Asks shows one row per thread, and each thread reads top to
  bottom.
- **Before you send, the Ask bar shows about how many AI calls an ask usually takes.**
- **Ask what MarkOS knows**, like "what did the AI cost this week?", and it answers from its own
  records, without waking the team.
- **Text you paste or drop into the Ask bar is marked**, however short: work built from it runs
  without your files, web search or private numbers, and the thread says so. To give the team
  those, rewrite it in your own words.
- **Four places instead of eight:** Today, Asks, Team and Settings, plus Products once you have a
  second product. Pause and Away sit at the foot of the sidebar; on a narrow window everything
  moves to one bar on top.
- **The Ask bar tops every screen.** Type or dictate, Enter sends, Shift+Enter adds a line, and
  `/` jumps to it from anywhere. It makes no AI call while you type (the old box did, to light up
  the team). "See it in Asks" opens what you just asked.
- **Asks** lists everything you asked for with one status word, and each ask shows the work it
  became and any question for you.
- **Review** is now where drafts wait (it was "Approvals"). The weekly review moved to
  Team › CMO › Weekly review, so an old `/review` bookmark now opens drafts.
- **Each seat keeps its own views as tabs** under Team: `/team/cmo/strategy`,
  `/team/sales/pipeline`, `/team/cfo/fundraising` and so on. Old addresses forward there (a
  temporary redirect, only after the local check passes).
- **Gone:** the notification bell (held sends and failed nights stay as banners; the rest is in
  Needs you), the meetings tiles and the team grid on Home, the team room, and AI meetings with
  their calendar. Old links open Asks.
- **Mac Calendar sync is gone.** If you used Mac Calendar sync, delete the "MarkOS" calendar in
  the Calendar app; MarkOS no longer updates it. Meetings that were still scheduled are marked
  cancelled when you update.
- **Light or dark follows your computer** unless you pick one.
- **Today** is one screen: a status line ("Last night: 6 done · 1 couldn't · ≈ 18 AI calls · uses
  your Claude plan · Next shift 02:00 · Run now"), Needs you, your latest asks and a few lines
  from overnight. Needs you has one count, the same number as the Today badge.
- **Answer a decision where you see it:** Approve sends the recommendation to the seat that made
  it (once, however many times you click), Edit puts it in the Ask bar for you to change first,
  Not now hides it until 06:00 tomorrow, and No hides it for good. Drafts are one "Review (n)
  drafts" row. Your own to-dos have Done and Not now.
- **What happened** shows every step of a night (time, who, the result, about how many AI calls
  and what they cost, and where the output is) and the full morning brief, with the scoreboard
  that used to sit on Home. The last 14 nights are one click away. Call counts are by time, so
  they carry "≈". Text from a customer and anything shaped like a key are never shown there.
- **Gone from Home:** the goals strip (goals are in Settings › Goals) and the scoreboard (now in
  What happened).
- **Team** shows who is doing what right now: the Chief of Staff and every seat that worked this
  week, each with a plain name ("Marketing · CMO"), one status word with its dot (Working, Needs
  you, Done, Couldn't do it, or Off while you've paused), and "today: n AI calls". The rest sit
  under "(n) more join when there's work". Below 1024px it's a list.
- **Each seat's desk** shows its status, what's on its desk, its latest reports and finished
  work, and what it does. "Ask Marketing" (or any seat) fills the Ask bar; nothing is sent until
  you press Enter.
- **Team › More** holds how the team works, who decides what, and every seat's playbooks.
- **Settings in one place.** One page, with a list of links at the top and the sections in this
  order: Your AI, Night shift (when it starts, Run now, and its limits), Connections (X, LinkedIn,
  email and product databases), Spend and caps (the most one job and one night may spend), Away and
  Pause, Backups (the folder they go to on this computer), Privacy and Your product. Advanced is
  folded away: a model per seat, house rules, you, and Light, Dark or match this
  computer.
- **Your product and Goals live under Settings** while you have one product (`/settings/product`,
  `/settings/goals`); `/products` opens them. With a second product, Products lists them all.
- **Easier to read:** status and error colours are darker in the light theme, and white text on
  the dark theme's buttons is clearer, so text keeps at least 4.5:1 contrast. Settings, goals and
  the product card use a breathing dot instead of spinners, with no tiny or all-caps labels.
- **The morning brief by email, to yourself (off by default).** Settings › Connections › Morning
  brief by email: type your address and MarkOS emails a confirm link that works only on this
  computer, once, for 24 hours (at most 3 a day). After you press Confirm there, each scheduled
  night emails you the headline, up to 3 decisions with their recommendations, how many drafts
  wait, and whether the night finished, with links back to Today, Review and What happened. It
  goes through Resend, so its text leaves this computer. Nothing is sent after Run now or while
  Paused; under Away it comes marked "while you're away". At most one per night, never retried;
  a failed send shows in Settings. Text from a customer and anything shaped like a key become
  "Open MarkOS to read this". Web addresses in the email's text become "(link removed)"; the
  only links are MarkOS's own. With `MARKOS_KEEP_LOCAL=1` nothing is sent and no address can be
  confirmed (Settings gets that switch in a later update).
- **The morning email's "Waiting over a day" section** lists up to 3 questions and gap cards
  that have waited more than a day for you, each listed once (an item can come again after you
  restore an older backup, or if MarkOS stopped while sending that email). It is part of the same email, never a second one.

## 30 November 2026: Pause, Away and the hold; the night shift at install; privacy fixes

### Safety: you stay in charge while you're away

- **Pause and Away, in the header.** Pause stops every AI call, including ones already running
  and Settings → Test AI connection, and holds every post and email until you resume. Away until a date holds every post and email
  (except, since Slice 2, the optional morning brief to your own address) and keeps the nights small (code checks and the brief only). Three days without a visit starts
  Away by itself. Only your click releases a hold.
- **Old approvals don't post by themselves.** An approval lasts 7 days, and nothing posts more than
  12 hours after its time without a fresh click. Those posts go back to drafts, with a note. This
  is applied at start-up before anything else runs, so a computer that was off for two weeks posts
  nothing when it wakes. Restores keep the same rules.
- **Every AI call has limits.** At most 3 attempts with the provider and a time limit, and a Stop
  stays a Stop. Test AI connection has the same limits, with a shorter time limit. A night stops at 40 AI calls on a plan, or 5 hours on a model on your computer,
  and always keeps one call for the morning brief.
- **The night's caps are checked before every AI call,** not only between steps, so a step that
  goes over stops before its next call (a retry, a format repair, a second search). Every night
  task and report has its own cap too (the per-run cap in Settings). A call whose price MarkOS
  can't compute shows as "price unknown", never $0, in the night log, reports and Settings; the
  dollar cap can't count it, so the 40-call and 5-hour limits hold it.
- **Reports only when there is news.** Code counts what changed for each exec since its last
  report. Nothing changed means no report and no AI call.
- **The failed-night banner.** If last night was missed, late, partial or failed, a banner at the
  top of every page says so until you dismiss it. Held sends show a banner with a Release button.
- **The night shift is scheduled at install** on Mac (launchd), Windows (Task Scheduler) and Linux
  (systemd or cron). If it can't be scheduled, the install warns and still finishes.
  `MARKOS_NO_SCHEDULE=1` skips it. A CI step schedules it, checks it, and removes it on all three
  systems, the Mac included. On Windows the task starts at the next 02:00, so an afternoon install
  never counts today's 02:00 as a missed night and runs one at once.
- **Only your clicks count as you.** Approvals need the MarkOS window from this start-up, so a page
  that fakes its origin can't approve anything. Instructions marked as yours come only from what
  you typed. Pasted outside text (a customer email, for example) is marked, and never reaches a
  call that reads your files or searches the web. That includes what the Customer team writes from
  it: its report, hand-offs, moves and the issues it files are marked too, as is every message
  about a marked task, a failed one included. Web searches see only public facts about a
  product, never your goals, calendar, budget or code.
- **Claude Code opens a product folder itself only when its deny rules cover every secret file
  there.** Otherwise it gets the same safe digest as other AIs. A link in the folder that points
  outside it, or at a secret under an innocent name, also means the digest, and a name in another
  case than the deny rules' (`PROD.PEM`) isn't counted as covered.
- **OpenRouter has a price.** It reports what each call cost, so the dollar cap counts it and
  Settings no longer calls it "price unknown". Its calls at $0 still show as "price unknown".
- **A restore never lifts Pause, even when it can't read it.** If reading whether MarkOS is Paused
  fails, the restore stops before changing anything.
- **Restoring from a backup on Docker (Mac) is safer.** It checks the backup before touching
  anything, keeps an owner-only copy of your current data, and puts it back if the backup won't
  load. A backup path typed relative to the current folder works (it was called damaged). Tested
  end to end on a throwaway Docker install: 5 of 5 cases. A restore reminds you that backups never
  hold your X or LinkedIn sign-ins: connect them again in Settings.

### Uninstall

- **`node scripts/markos.mjs uninstall`** takes MarkOS off a Mac, Windows or Linux computer: the
  scheduled night shift, the Desktop app or shortcut (and the Linux app-menu entry), the running
  server and database, and the database programs. It keeps your data (the database, its keys, your
  AI settings, backups, logs) and prints what it removed and where your data is. `--delete-data`
  removes the data too, only after you type a phrase. `--dry-run` only lists. It removes only
  what this install made: its own night job, and only if it runs this copy; a shortcut that opens
  this copy; its own server, found by the folder it runs in (Next.js renames its process, so its
  command line can't tell). If another copy of MarkOS uses the same data folder, or a MarkOS
  server answers that no pid file names (a dev server), nothing is removed. A folder without MarkOS's own files (or your home folder) is never touched, and the
  database programs stay while a test database or anything else runs from them. On Linux it says
  so when systemd may still have the night timer loaded. Nothing outside MarkOS's folders is
  deleted (backups in iCloud Drive and the code folder are listed for you). A CI step uninstalls
  on every system after the tests and checks the app is gone and the data kept.
- **A second Mac install keeps to its own.** With `MARKOS_HOME` and `MARKOS_PORT`, its night shift
  talks to its own port and logs in its own folder, and its backups stay in its own folder instead
  of the usual install's iCloud Drive folder (where they pruned its backups).

### Privacy: what the README promises is now true

- **No Next.js telemetry.** Next.js sends anonymous usage data from `next build` and `next start`
  unless told not to. MarkOS now sets `NEXT_TELEMETRY_DISABLED=1` everywhere it builds or starts
  the app: `markos.mjs` (Mac, Windows and Linux, and the Windows and Linux shortcuts) and the Mac
  Desktop app and night shift. A test checks every place that starts Next.
- **The r.jina.ai page reader is off by default.** Before, with no Firecrawl key (or when Firecrawl
  failed), REX sent your product's address to r.jina.ai, a third-party reader. Now this computer
  reads the page itself, as QA's nightly checks already did. To use r.jina.ai, add
  `MARKOS_JINA_READER=1` to `.env.local`. The old `MARKOS_DISABLE_JINA_FALLBACK=1` still turns it
  off.
- **A privacy section in the README and in Settings** lists everything that leaves your computer:
  calls to your AI, page reads, Mac backups to iCloud Drive (and how to keep them local),
  browser dictation, emails on your click and posts you approved, connected databases, and downloads at install
  and build time. Settings no longer says "nothing leaves this computer except the calls to the AI
  you pick", which wasn't true.
- **The retired assistant is gone.** Its two API routes, its side panel and the unused run panel
  are deleted, and the README no longer lists it.
- **The exec skills no longer assume a founder in India.** Pricing, payment, channel and copy
  advice now follows each product's currency and geography. India stays as one example among
  several.
- **Windows on ARM:** the README now says plainly that Windows is x64 only.

## 29 November 2026: security and safety fixes

- **The Mac night shift keeps your settings.** launchd starts the night shift without your
  shell's environment, so a MarkOS installed with `MARKOS_HOME` or its own ports ran the night
  against the default folder. The launchd job now carries `MARKOS_HOME`, `MARKOS_PORT`,
  `MARKOS_PG_PORT` and `MARKOS_REST_PORT`, and a second install gets its own job and log, as on
  Linux and Windows.
- **This computer only.** `npm run dev`, `npm start` and the README's dev command now bind
  127.0.0.1, like `markos.mjs` and the start scripts already did. Before, those three listened on
  every network interface, so another device on the same network could reach the server by
  sending a `localhost` Host header. A test checks every documented way to start the server.
- **No keys on the command line.** The database key check in `lib-start.sh`, its `.env.local`
  comparison and the night shift's local token now reach `curl` and `grep` through stdin. Before,
  they were program arguments, which any user of the computer can read with `ps`.
- **Posts go out with the words you approved, once.** The publisher now posts the row it claimed,
  not a copy read just before, so an edit (or a rewrite and re-approve) made while another post is
  going out is what gets posted. A post whose outcome is unclear (the connection dropped, or no
  answer within 60 seconds) goes back to drafts for you to check, instead of back to approved and
  re-sent every 5 minutes. A refusal, or a failure before anything was sent, is still retried.
  Each post records the exact text that went out.
- **The unused "post now" API route is removed.** Nothing in MarkOS called it, and it could post
  free text, or a piece that wasn't approved, to any platform.
- **Restores are all or nothing.** `markos.mjs restore` loads the backup in one transaction. Before,
  the tables were emptied first, so a failed restore left them empty or half loaded, and an open
  MarkOS could see that while it ran. With Docker, `restore-data.sh` still rebuilds the empty schema
  first (`supabase db reset`), then loads the backup in one transaction that stops on the first
  error, so a failed load leaves an empty database, never a half-loaded one. Posts approved in the
  backup now come back as drafts to approve again, so an old approval never posts by itself once X
  or LinkedIn is connected.
- **The scheduled night shift on Linux and Windows** now carries this install's folder and ports
  (`MARKOS_HOME`, `MARKOS_PORT`, the database ports, an `XDG_DATA_HOME` set in a shell profile).
  Before, systemd, cron and Task Scheduler ran it without them, against the default folder. A
  second install gets its own timer, task and cron line instead of replacing the first's, and on
  Linux the end of the night no longer stops a server that an open MarkOS window is using.
- **Apple silicon with Intel Node.** The database programs record which system they were set up
  for, and are set up again (once, data untouched) when that changes. Before, a Mac that switched
  to the arm64 database could keep an old x64 PostgREST next to it and fail to start.
