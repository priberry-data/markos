# Changelog

## 30 November 2026: Pause, Away and the hold; the night shift at install; privacy fixes

### Safety: you stay in charge while you're away

- **Pause and Away, in the header.** Pause stops every AI call, including ones already running
  and Settings → Test AI connection, and holds every post and email until you resume. Away until a date holds every post and email
  and keeps the nights small (code checks and the brief only). Three days without a visit starts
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
