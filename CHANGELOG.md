# Changelog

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
