# MarkOS by Priberry

**[markos.priberry.com](https://markos.priberry.com)** · open source (Apache-2.0) · runs on your own computer: Mac, Windows or Linux

An executive team that runs on your own computer and works overnight. Every morning
you open it to a brief from Myra, your Chief of Staff, with reports from your CMO, CFO,
CPO, CTO and Sales across every product you run. You write one instruction, in any
words, and your Chief of Staff sends each part to the exec who owns it.

Under the CMO sits a marketing team that researches the live web, drafts a strategy
**you approve**, writes your content, finds where your audience is, and reviews its
own work before you see it.

Single-user and local-only: no login, no cloud database, nothing deployed, no telemetry. **You choose the
AI**: your Claude plan through Claude Code (the default, with no API key and no per-call bill),
an API key from Gemini, OpenAI, OpenRouter, Groq, DeepSeek, Mistral and others, or a free model
on your own computer with Ollama or LM Studio. See [Choosing your AI](#choosing-your-ai), and
[Privacy](#privacy-what-leaves-your-computer) for everything that does leave your computer.

**Calendar files, Plausible numbers, a Test for each role you add, and what the team remembers:**

- **Put MarkOS’s dates into the calendar app you use, as calendar files you import.** “Add to calendar” is on a privacy request’s reply-by date and on a new role’s last trial night (an about date). A card that asks you to book a meeting has “Make a calendar file”, from words you type (not on a card that came from marked text, such as text you pasted or a customer’s words). Settings → Calendar has one file with all of them; import it again to bring in new dates.
- **Code builds every calendar file, with no AI call.** There’s no feed, and MarkOS sends the files nowhere. A privacy request’s date never holds who sent it, their address or the subject.
- **Connect Plausible to give the team your site’s visitor numbers.** MarkOS’s own code reads five numbers for the last 7 and 30 days, read-only, through Plausible’s v1 Stats API. Analytics and Marketing get the numbers only; the top sources are shown to you alone. A number Plausible doesn’t give reads “unknown”, never 0.
- **A role you add takes the full-size Test on its own AI before its first task,** priced before it runs (one or two AI calls). Pick each added role’s AI in Settings → Advanced; the AI Engineer’s row offers Claude Code models only.
- **What the team remembers is only what you apply.** Myra is asked at most once a week, on a night the shift runs in full (unless the night stopped while she was being asked), and picks lines from the team’s own finished work; a card in Needs you shows each one and where it came from. A line from work that used outside sources (the web, a link or your repo) isn’t shown to Myra while it waits: code lists it on the card for you. Lines are kept per role, across your products, up to 1,500 characters a role, and never go with a web search or a file read. Work marked as a customer’s words or text you pasted, and work that read your notes folder, adds no line. The Customer team, Support, Community Manager, Recruiter and the AI Engineer remember nothing.
- **Support catches more hidden text in emails, and removes fewer links to your own site from its drafts.**
- **Not tried yet:** importing the files into a calendar app, a live Plausible account, and Myra’s weekly pick on a real AI.

**An AI Engineer that prepares code changes:**

- **Add an AI Engineer.** It prepares code changes in its own copy of one repo you pick, and runs your tests on them. You open each pull request and merge on GitHub.
- **It has no shell and no web tools.** Your tests run in a sandbox with networking switched off.
- **Its GitHub token stays with MarkOS’s own code, and a pull request opens only when you click.**
- **It runs on Claude Code only,** signed in with your Claude plan.
- **Windows:** through WSL2. Its process handling is checked automatically; it hasn’t been tried on a real Windows PC yet.
- **Not tried against a live repo yet:** pull requests were checked against a stand-in GitHub with hand-written responses.

**Support, a read-only inbox, GitHub and Stripe numbers, and your notes:**

- **Support sorts customer emails and drafts replies.** It stays off until you paste an email or connect an inbox. You send each reply from your own mail app: MarkOS never sends one.
- **Code cleans every draft Support writes:** links off your site and other people’s addresses and phone numbers are removed, refund and date promises are flagged for you, and a line says the reply was drafted with AI. A message that tries to instruct the AI is marked when spotted.
- **Support reads your inbox without changing it:** it never deletes, moves, flags or marks a message as read. It reads every 15 minutes while MarkOS runs, and on nights the shift runs in full.
- **If MarkOS can’t read your inbox three times in a row, or a customer has waited more than a day, you see it the next time you open MarkOS.** Support’s room tells you when customer emails would go to an AI that isn’t on this computer.
- **Connect GitHub and Stripe to give the team numbers to work from.** MarkOS’s own code reads them. Keys stay on this computer and are never shown to the AI. The team sees counts, totals and the latest release tag only, never issue text or customer names. MRR is list prices before discounts, coupons and tax; trials and tiered or metered prices are not counted.
- **Point a product at a folder of notes.** The executives, and a hired Designer, Legal & Compliance or Security, read them and can cite them. Notes are treated as outside text: facts to use, never instructions. They never go to a web search, and Support, Community Manager and Recruiter never get them.
- **Not tried on live accounts yet:** the inbox, GitHub and Stripe readers were checked against a scripted mail server and hand-written responses.

**Add a role, tabs for each product, and numbers to watch:**

- **Add a role when the work needs one.** Myra suggests it with what it would cost, and nothing joins the team until you click Approve.
- **Five roles are ready to add:** Designer, Community Manager, Recruiter, Legal & Compliance and Security. An AI Engineer is a sixth, on Claude Code only.
- **The executives can pass work to roles you've added.** A hand-off to a role that isn't on the team isn't passed on, and it never adds one.
- **Every new role starts with a trial of 14 full nights.** At the end you choose Keep, Extend or Retire.
- **With a second product, each one gets its own tabs:** Overview, Marketing, Users, Code and Goals.
- **With a product database connected, Analytics suggests up to 5 numbers to watch each week.** Once you approve them, they rerun each night the shift runs in full, without an AI call, and any number past its watch-out line shows on the Monday page.

**Three-screen setup, a limit per team member, and a Monday page:**

- **Press Cmd+K (Ctrl+K on Windows and Linux) to go anywhere or search your asks, work, decisions, drafts, products and team.** The palette never sends anything to the team.
- **Setup takes three screens:** test your AI with a real job, say what you’re building, and pick your first goal. You see first results at once, before any AI runs.
- **Give a team member a nightly limit on AI calls.** Your own asks are never limited.
- **Every Monday, a page built by MarkOS itself, not an AI:** the week in numbers, your goals, how each team member did, and what customers raised, as counts.
- **When the week took more than 30 minutes a day, Myra suggests up to three things to cut.** Nothing changes until you click.
- **Every release runs a 14-day test with no one at the keyboard, on Mac, Windows and Linux.** It checks that nothing is sent without a click.

**Checked drafts, team members you can steer:**

- **Every draft is checked by code before you see it.** A placeholder like [Name], anything shaped like a key or password, or an X post over its length limit blocks approval until it’s fixed. Numbers MarkOS can’t find in what the team was given, and links to your own site that don’t answer, are flagged.
- **Then the Checker, a team member of its own, reads each draft.** Each draft says whether a second AI checked it, the same AI that wrote it, or, when MarkOS can’t tell, that it may be the same one. When the Checker can’t run, drafts say “Not checked yet” and must be approved one at a time. Only drafts that passed go in Approve all.
- **Review is one list across your products, and you can work it from the keyboard:** J and K move between drafts; A approves, E edits, C asks for changes, R rejects, S snoozes until tomorrow morning and X selects. A and X work only on posts that passed their checks; messages to people always need their own click. After A, Undo works while the post is still waiting to go out.
- **Turn any team member off, except Myra:** its open work is cancelled, a call already under way is stopped within seconds, and it starts no new AI calls until you turn it back on. Work that would go to it becomes a card, where Myra can draft it, without tools, when you ask. Restoring a backup doesn’t turn it back on. While Marketing is off, no launch starts.
- **Each team member has a room on Team:** what it’s doing right now, and its AI calls and cost this week. Team also shows who works for whom.
- **Team members can bring you a decision, with options and a recommendation.** Nothing is decided without your click.
- **A decision in the morning brief names the report, task or goal it follows from, with a link.** On a night when a customer’s words fed the brief, MarkOS asks once more using only the other inputs, so some decisions can still be approved with one click.

**Nights you can predict, on any AI:**

- **One switch, Keep everything on this computer:** MarkOS then uses only an AI running on this computer, with no web search, no cloud AI, no outside page reader and no morning email. Still going out: emails and posts you choose to send, this computer's own visits to your site, databases you connected, and dictation in Chrome. Backups stay on this computer too (on a Mac, not in iCloud Drive, unless you set MARKOS_BACKUP_DIR). It turns on by itself when every seat runs on this computer, and then stays on until you turn it off.
- **When your Claude plan runs out at night, MarkOS can carry on with a free model on your computer until 7am:** an Ollama model that passed the full-size Test. It's off until you turn it on, it never moves your work to a paid key, and work that needs the web or your files waits for your plan.
- **Repeat an ask you typed every night, every week or every month.** Press Repeat this on a finished ask that went to one person, with no pasted or customer text. Repeats run in the night shift, inside the same limits, and never act on your behalf.
- **Before the night starts, see what it will do:** about how many AI calls, when it stops, and who pays. Marketing passes, Data runs and customer drafts that don't fit move to the next night, and a repeat waits for its next turn; your own asks are never held back.
- **A $5 nightly cap on paid AI keys, unless you change it.** It counts the calls whose price MarkOS knows (the night's 40-call cap covers the rest), and your Claude plan doesn't count toward it. At $0, no paid key is used that night; your own asks wait for one, and other work that would need one is skipped or cancelled.
- **When your AI stops answering at night, the night stops and you get one message saying why**; no one on the team is blamed for it.
- **Ready for a small model on your computer.** Run the full-size Test in Settings; if the model's answers aren't reliable, MarkOS asks it for simpler ones.

**Restarts pick the work back up, your asks first:**

- **Close MarkOS in the middle of a job:** work that was cut off goes back in the queue and runs again from the start, and an ask you just sent still gets passed on; a post that was mid-send goes to drafts, marked “may have gone out”. Daytime work starts again when MarkOS reopens. A scheduled night shift that was cut off is picked up again if MarkOS starts before 07:00, without redoing the steps it finished; otherwise its work waits for the next night.
- **Your asks go first.** When the team is busy on a model that does one job at a time, you see how long the current job has left, and you can stop it: when that job is a single task, Stop it moves it aside so your ask goes next.
- **Approved posts go out within the hour even while MarkOS is closed, between 07:00 and midnight, as long as your computer is on.** A check runs every hour from 07:00 to 23:00, starts MarkOS only when a post is due within the hour, keeps it running while another post is due within the hour, then stops it. The last check is at 23:00: a post due between midnight and 07:00, or one that check didn’t see, goes out at the 07:00 check, or earlier while a night shift is running.
- **Every post and email has one record: sent, or “may have gone out”.** When MarkOS can't tell whether a send went out, Needs you says so, and MarkOS never retries it by itself. A post the platform refuses goes back to drafts with the reason.
- **A team member that fails three nights running is turned off until you turn it back on.** A failure caused by your AI provider never counts against it. Turn it back on runs the full-size Test first. When one model's answers aren't usable, a card in Needs you asks you to try a larger model.
- **Questions you leave unanswered for a week are withdrawn, and you see a countdown first.** From day 4 the card says when, with Keep it for 7 more days, once. Nothing is answered for you.
- **See how many minutes a day you spend in MarkOS.** Only minutes while MarkOS is open and in use count, and they stay on this computer.
- **Changing the Customer team's AI provider in Settings now asks you to confirm first,** because customer emails go to that provider.

## What it is

An open-source AI executive team for founders. MarkOS's agents can search the web and read
the folders you point them at. They never run commands. The AI Engineer, only if you add it,
edits files in its own copy of one repo you pick. Nothing is posted, sent or pushed without
your click.

## Requirements

MarkOS runs on **Mac, Windows and Linux**. On every change, [CI](.github/workflows/ci.yml)
installs it from scratch on Windows x64, Linux (x64 and arm64) and an Intel Mac, with the one-line installers
too, starts the server, checks its pages, backs up, runs a night shift and the full test suite.
Its newest steps schedule the night shift the way install does (launchd on the Mac, a systemd
timer or cron on Linux, Task Scheduler on Windows), check the job before removing it, then
uninstall and check the app and shortcut are gone and the data is still there (the CI runs show
where each step has passed). Apple-silicon Macs get the same run every week and after each slice release, when GitHub has an
Apple-silicon Mac free (its arm64 Macs are often at capacity); the last passing run was on
3 Dec 2026. MarkOS has been used day to day on a Mac.

CI also runs MarkOS against a real model on the CI machine (Ollama with a small model), through
both its Ollama connection and its OpenAI-compatible one.

What CI can't cover: a real Windows or Linux desktop (the window and shortcut are checked, not
clicked), real Claude Code on Windows or Linux (CI machines aren't signed in to a Claude
plan, so agents there run on a stand-in), and the hosted APIs (OpenAI, OpenRouter, Groq and the
rest need keys, so they're checked against stubs of the OpenAI chat-completions format and
OpenRouter's documented search format, not live). If anything fails on your machine, please
[open an issue](https://github.com/priberry-data/markos/issues).

- **Mac** (Apple silicon or Intel), **Windows 10 or 11** (x64 only), or **Linux** (x64 or arm64).
  Windows on ARM is not supported yet: `doctor` stops there.
- Node 22 or newer (`node --version`), from [nodejs.org](https://nodejs.org), your package manager, nvm, fnm or volta
- An AI for the team, any one of these (you pick it in Settings → Your AI after installing):
  - **Claude Code**, signed in to your Claude plan: no per-call bill.
    Mac or Linux: `curl -fsSL https://claude.ai/install.sh | bash` · Windows (PowerShell):
    `irm https://claude.ai/install.ps1 | iex` · then run `claude` and type `/login`
  - **an API key**: Gemini, OpenRouter, OpenAI, Groq, DeepSeek, Mistral, Together, xAI, the
    Anthropic API, or any OpenAI-compatible server
  - **a free model on your computer**: [Ollama](https://ollama.com) or [LM Studio](https://lmstudio.ai)

That's all. No Docker. `node scripts/markos.mjs doctor` checks it before you start.

## Install

One line. It puts MarkOS in `~/markos` (git if you have it, otherwise a download from GitHub)
and runs the installer. Run it again to update.

**Updating from an older version:** if you used Mac Calendar sync, delete the "MarkOS" calendar
in the Calendar app; MarkOS no longer updates it. Its dates now come as calendar files you import
(Settings → Calendar).

**Mac or Linux**

```bash
curl -fsSL https://markos.priberry.com/install.sh | sh
```

**Windows** (PowerShell)

```powershell
irm https://markos.priberry.com/install.ps1 | iex
```

Read them first if you like: [install.sh](site/install.sh), [install.ps1](site/install.ps1).
Or clone and run the installer yourself:

```bash
git clone https://github.com/priberry-data/markos && cd markos && ./install.sh                                # Mac or Linux
git clone https://github.com/priberry-data/markos; cd markos; powershell -ExecutionPolicy Bypass -File install.ps1   # Windows
```

It checks your computer, installs, sets up the database and puts MarkOS on your Desktop: an
app on a Mac, a shortcut on Windows, a launcher (and an entry in your app menu) on Linux. Run it
again any time; it's safe.

Then open **MarkOS** from the Desktop, or run `node scripts/markos.mjs open`. It starts the
database if needed, builds when the code has changed, and opens on the morning brief in its own
window (Chrome or Edge; otherwise your default browser). Closing the window stops the server
once any work in progress finishes.

Everything else is one command too, the same on every system:

```bash
node scripts/markos.mjs start | stop      # the server and database, without a window
node scripts/markos.mjs night-shift       # run the night shift daily at 02:00 (add "remove" to undo)
node scripts/markos.mjs backup            # back up your data now
node scripts/markos.mjs restore <file>    # put a backup back
node scripts/markos.mjs uninstall         # take MarkOS off this computer, keeping your data
```

**Where MarkOS keeps its files**

| | Data | Logs |
|---|---|---|
| Mac | `~/Library/Application Support/MarkOS` | `~/Library/Logs/MarkOS` |
| Windows | `%LOCALAPPDATA%\MarkOS` | `%LOCALAPPDATA%\MarkOS\logs` |
| Linux | `~/.local/share/markos` | `~/.local/state/markos/logs` |

**Light on memory.** The database is Postgres 17 with PostgREST in front, running directly
on your computer: about 80 MB of memory when idle (measured on a Mac). The installer downloads
Postgres from npm (once) and PostgREST from its GitHub release, checked against its published
checksum, into the `runtime` folder above. Pages poll for updates every few seconds, and only
while the tab is visible.

**The database stays on your computer** (its backups may not: on a Mac they go to iCloud Drive
when it's on, see [Your data](#your-data)). Both ports listen on 127.0.0.1 only. Each install
signs its keys with its own random secret (`jwt-secret` in the data folder), and a request
without the server's key gets nothing.

**Already on Docker? (Mac)** Earlier versions ran the database in Docker with Supabase, using a
2 GB VM. They keep working as they are. To move off Docker, run
`./scripts/setup-db.sh --native`: it copies every row across and leaves the Docker volume
untouched. To set up a new install on Docker anyway, use `./install.sh --docker`; it needs
`brew install colima docker supabase/tap/supabase`, caps the VM at 2 GB
(`MARKOS_VM_MEMORY`), runs only the Supabase services MarkOS uses, and binds them to this
Mac. Start a Docker database with the scripts, not a bare `supabase start`: without this
install's secret it comes up on keys that match nothing.

**Uninstall**

From the MarkOS folder (`~/markos` if you used the one-line install), on any system:

```bash
node scripts/markos.mjs uninstall                 # remove MarkOS, keep your data
node scripts/markos.mjs uninstall --dry-run       # only list what it would remove and keep
node scripts/markos.mjs uninstall --delete-data   # remove your data too
```

It removes the scheduled night shift (launchd, Task Scheduler, or the systemd timer or cron line),
the MarkOS app or shortcut on your Desktop (and the Linux app-menu entry), the server and database
if they are running, and the database programs. It asks you to type `yes` first (`--yes` skips
that), then prints exactly what it removed and where your data is.

Your data stays: the database, its keys, `ai.json` (your AI settings), `outside-keys.json` (your
inbox, GitHub, Stripe and Plausible keys), `support-erased.json` (the record of senders you
erased), `ai-policy.json` (your team's AI choices and each role's Test), the `calendar` folder
(the calendar file), backups and logs, in the folder in the table above. `--delete-data` removes those too, only after you type
`delete my MarkOS data`; nothing skips that step. It never deletes anything outside MarkOS's own
folders: backups kept elsewhere (iCloud Drive on a Mac, or `MARKOS_BACKUP_DIR`) and the MarkOS code
folder, with its `.env.local`, are listed for you to delete yourself.

It removes only what this install made: its own night job (a second install with its own
`MARKOS_HOME` has its own job name) and only if it runs this copy of MarkOS, a shortcut only if it
opens this copy, and the server only if it runs from this copy's folder. If another copy of MarkOS
uses the same data folder (its server is running, or the night job runs it), uninstall removes
nothing and says so: uninstall from that copy, or give each copy its own `MARKOS_HOME`. It never
touches a folder without MarkOS's own files in it, or your home folder; the database programs stay
while anything still runs from them. It won't run while the team is working or a MarkOS window is
open. An install on Docker (Mac) keeps its database in Docker; uninstall leaves Docker
alone.

## First run

1. Settings → **Your AI**: pick the AI your team runs on. **Test AI connection** then checks that
   it answers, that every model you picked exists, and that a live web search returns sources
   (or tells you web search is off).
2. **Products**: add each product, point it at its repo folder, press *Read the product*, and
   confirm what the team read. Where the repo contradicts itself, both versions are listed and
   nothing is guessed.
3. **Night shift**: `node scripts/markos.mjs night-shift` runs it every day at 02:00 (launchd on a
   Mac, Task Scheduler on Windows, a systemd user timer or cron on Linux). A computer that was
   asleep at 02:00 runs it when it wakes (Mac, Windows, systemd), and one that was off runs it when
   it next starts (Windows and systemd, not a Mac). With cron, a missed night is skipped.
4. Optional, in `.env.local`:
   - `RESEND_API_KEY` + `RESEND_FROM_EMAIL` to send outreach you approve, and, if you turn it on
     in Settings › Connections, the morning brief to your own address
   - your own X / LinkedIn app keys, then connect them in Settings so approved posts go out on time
   - `GEMINI_API_KEY` / `ANTHROPIC_API_KEY`, if you'd rather keep those keys here than in
     Settings (these win over Settings)
   - `FIRECRAWL_API_KEY` to read product sites through Firecrawl, or `MARKOS_JINA_READER=1` to let
     the r.jina.ai page reader read them when Firecrawl isn't set up or fails (both off by default; see
     [Privacy](#privacy-what-leaves-your-computer))

## Choosing your AI

Settings → **Your AI** puts the whole team on one AI in a click; the Models list below it can set
any single agent apart. Keys you enter there are saved in MarkOS's own folder on your computer
(`ai.json`, readable only by you), never in the database, never shown again.

| AI | Cost | Web search | Your code |
|---|---|---|---|
| **Claude Code** (default) | your Claude plan, no per-call bill | yes | opens files itself, read-only (the AI Engineer, if you add it, also edits its own copy of one repo) |
| **Gemini** | free tier, then per call | yes, with billing on (5,000 searches a month free) | a digest MarkOS reads |
| **Anthropic API** | per call | yes (Sonnet 5, Opus 5) | a digest MarkOS reads |
| **OpenRouter** | per call; some models free | yes | a digest MarkOS reads |
| **OpenAI, Groq, DeepSeek, Mistral, Together, xAI**, any OpenAI-compatible server | per call | no ¹ | a digest MarkOS reads |
| **Ollama, LM Studio** | free, runs on your computer | no ¹ | a digest MarkOS reads |

¹ An AI that can't search is never asked to pretend. If Claude Code, a Gemini key with billing on
or an Anthropic API key is also set up, web searches go there, in that order (a team running on
OpenRouter searches on OpenRouter itself). If one can't be used (not signed in, no billing), the
next takes over. A team on your Claude plan only ever searches on Claude Code, so nothing moves
onto a per-call bill. A plan's usage limit stops a search there rather than moving it elsewhere:
a launch stops (start it again after the reset), a queued task waits for the next night shift,
and the night shift waits for a reset that comes before morning; on a team running on another AI,
which only borrows Claude Code to search, the rest of the night goes on. If none can search,
research agents stop and say web search is needed, and other agents carry on without the web,
listing what needs checking instead of citing pages (a task whose web search couldn't run says so
in its summary).

**Your code, without Claude Code.** Only Claude Code is trusted to open files, and only with
read-only tools, except the AI Engineer, if you add it, which also edits files in its own copy of
one repo. Every other AI gets text in and text out, never a tool that touches your
computer (Gemini, the Anthropic API and OpenRouter run web searches on their own servers):
MarkOS itself reads the list of files git shows (the ones it tracks, plus new ones it doesn't
ignore), the README and the project files (`package.json` and the like), skips `.env*`, keys,
links and anything named like a secret, and puts that digest in the prompt.

**Local models.** Ollama is used through its own API so each call gets a context window big
enough for MarkOS's long prompts (its OpenAI endpoint can't set that, and Ollama's default
window, 4k tokens on most laptops, would cut them off). Ollama is told to refuse a prompt rather
than cut it short; on a model with a small window, the answer gets what the prompt leaves. Small models (under about 7B) often get the fixed formats wrong; MarkOS checks
every answer, asks once for a fix, and otherwise fails clearly rather than saving half an answer.
The full-size Test in Settings sends one seat-sized job about a made-up product; a model that fails
it, or needs a second try, is asked for simpler answers. A role you add takes the same Test, with a
job of its own size, on its own AI before its first task (the AI Engineer has its practice run
instead).

**Cost.** MarkOS counts what Gemini, Anthropic API and OpenRouter calls cost, and local models
cost nothing. For other API keys it can't see prices, so the per-run and nightly caps can't stop
them: set a spending limit with that provider.

## Finding your way

MarkOS has four places, in the sidebar (a bar along the top on a phone-sized window), and the
Ask bar on top of every screen. Press `/` anywhere to jump to it; Enter sends. Ask in plain
words: your Chief of Staff passes it to the person who owns it, asks one question when it's
unclear, and turns any part no one on the team can do into a card with your choices. Ask what MarkOS knows, like "what did the
AI cost this week?", and it answers from its own records, without waking the team. Before you
send, the Ask bar shows about how many AI calls an ask usually takes.

| | What it answers |
|---|---|
| **Today** | What needs me? Everything waiting for you, most important first, then the morning brief. **Review** (from Today) shows every draft post and outreach message exactly as it will go out; nothing goes out until you approve it. |
| **Asks** | What did I ask for, and how far did it get? Each ask is a thread you read top to bottom: how your Chief of Staff read it, who took each part, and what came back. Every ask ends Done, Needs you, or Couldn't do it. Needs you and Couldn't do it say why. Follow up in the same thread and it goes back to whoever did the last part, or MarkOS asks which one when several did. |
| **Team** | Who does what? Each seat has a desk, and the seats that own views keep them as tabs: Marketing's research, strategy, content, images, search, communities and creators, and weekly review; Sales' pipeline; the Customer team's customers; Engineering's live pages; the CFO's fundraising. |
| **Settings** | Your AI, the night shift, connections and limits. Goals live under Settings too. |

With a second product, **Products** joins the sidebar. Pause and Away sit at the foot of the
sidebar. Old addresses (`/brief`, `/inbox`, `/approvals`, `/strategy` and the rest) still work:
they forward to the new place.

## How MarkOS protects your machine

Each line is checked by a test you can run. For the agent rows, the AI Engineer's included, the
tests check what MarkOS asks Claude Code for (which tools, which deny rules, which environment) on
every call; Claude Code's permission system enforces them. The AI Engineer's Claude Code also runs
inside the OS sandbox below, with networking on so it can reach Claude.

| Promise | Test |
|---|---|
| Every agent except the AI Engineer gets only the tools a step needs: web search, or read-only file tools. Never write, edit or shell tools. | `tests/llm/claude-code.test.ts` "gives each call only the tools it needs" |
| The AI Engineer (only if you add it) reads and edits files only in MarkOS's own copy of the one repo you picked: no shell, no web, no MCP. | `tests/engineer/runner.test.ts` "asks Claude Code for exactly five file tools, inside the copy"; `tests/engineer/preflight.test.ts` |
| Its environment holds no keys: not your AI keys, database keys, GitHub token or anything named like a key. The one exception: the Claude Code process it runs gets a short-lived Claude sign-in token (it lasts hours; never your refresh token or any other service's token) so it can talk to Claude; nothing else it runs gets it, and it is never on a command line. | `tests/engineer/runner.test.ts` "the environment is an allowlist", "CLAUDE_CODE_OAUTH_TOKEN is never in the allowlist", "no leak: the token is in no argv…"; `tests/engineer/sandbox.test.ts` "no leak: a test run’s environment…"; `tests/engineer/sign-in.test.ts` |
| Your packages install from your own lockfile with install scripts off, before the AI starts. Your tests then run in a sandbox with networking switched off and your home folder hidden (Mac: sandbox-exec; Linux: bubblewrap; Windows: through WSL2). If the sandbox check fails, nothing runs. | `tests/engineer/sandbox.test.ts`, `tests/engineer/sandbox-builders.test.ts` |
| Changes to CI, deploy files, hooks, test settings or lockfiles, or to more than 10 files, are refused, and so is anything shaped like a key. | `tests/engineer/checks.test.ts` |
| A pull request opens only when you click, from a branch MarkOS made, and MarkOS has no merge button. The GitHub token is held by MarkOS's code and never reaches the AI. | `tests/engineer/open-pr.test.ts`, `tests/engineer/github-write.test.ts` |
| One call never gets both the web and your files, so a web page can't steer an agent into leaking a file. | `tests/llm/claude-code.test.ts` "never gives one call both the web and files" |
| File-reading calls are denied `.env*`, `*.pem`, SSH keys and anything in a `.ssh` folder, in every folder they may read and everywhere else. Checked against real Claude Code on a Mac; on Windows the rules use Claude Code's documented path form (`/c/...`), not yet checked against real Claude Code there. | `tests/llm/claude-code.test.ts` "denies reading secret files" |
| An `ANTHROPIC_API_KEY` in your environment never quietly moves billing off your plan. | `tests/llm/claude-code.test.ts` "never lets an API key switch billing" |
| Every AI other than Claude Code gets no tool that touches your computer: text in, text out (a web search, where the AI does one, runs on the provider's servers). For them MarkOS reads a digest of your code itself, which never lists or reads `.env*`, keys or secret-named files, never follows a link, and never reads anything git ignores, even when the product folder is inside a bigger repository. | `tests/engine/repo-digest.test.ts`, `tests/llm/openai-compat.test.ts`, `tests/llm/gemini.test.ts`, `tests/llm/anthropic.test.ts` |
| An AI that can't search the web is never asked to: searches go to one that can, or the agent says it had none. A team on your Claude plan never has its searches moved onto a per-call API bill. | `tests/llm/routing.test.ts`, `tests/engine/execs.test.ts` "goes on without the web, and says why" |
| A cited file must be a real file inside a folder the agent could read (a full path, or one relative to that folder, as the code digest lists them), and never a secret file. | `tests/engine/citation.test.ts` |
| API keys entered in Settings are saved readable only by you, in MarkOS's own folder, and never sent back to the browser. | `tests/llm/openai-compat.test.ts` "the saved connection" |
| The server answers only this computer. Other websites (a page another program serves on this computer included), and pages whose domain points at 127.0.0.1, can't change anything. A change needs a click in the MarkOS window (it carries this start-up's nonce); the local token opens only the night shift's `/api/night`. | `tests/utils/local-guard.test.ts` |
| The database gives nothing to a request with no key or the anon key, so a web page can't read it through 127.0.0.1. | `tests/engine/db-access.test.ts` |
| Database keys and the local token never appear on a command line, where any user of the computer could read them with `ps`. | `tests/utils/script-secrets.test.ts` |
| A post goes out with the words the piece holds at the moment it is claimed, never an older copy. A post whose outcome is unclear (the connection dropped, no answer) goes back to drafts for you to check instead of being sent again, so it can't post twice. | `tests/engine/publish.test.ts` "what goes out is the claimed row, and an unsure post is never retried" |
| A restore (`markos.mjs restore`) is all or nothing: if it fails, your data is as it was. (A Docker install's `restore-data.sh` rebuilds the empty schema first, then loads the backup all or nothing.) Posts that were approved in the backup come back as drafts to approve again, so an old approval never posts by itself. | `tests/engine/restore.test.ts` |
| Text you paste or drop into the Ask bar is marked, and so is a customer conversation you paste on the Customer team's page. Work built from either runs without your files, web search or private numbers. | `tests/company/threads.test.ts` "a pasted ask", `tests/ui/ask-paste.test.ts`, `tests/company/taint.test.ts` |
| Every agent prompt carries the chain of command. | `tests/engine/team.test.ts` "no agent prompt in the engine is written without it" |

Windows: through WSL2. Its process handling is checked automatically; it hasn’t been tried on a real Windows PC yet.

Linux: the AI Engineer's sandbox is bubblewrap (`sudo apt install bubblewrap`, or your
distribution's bubblewrap package), which needs unprivileged user namespaces. Some systems
restrict them (Ubuntu 24.04 does, through AppArmor). Then MarkOS's checks say so, and the AI
Engineer doesn't run: it never runs without its sandbox. Use your distribution's own documented
way to let bubblewrap create user namespaces. Checked in containers and CI so far, not yet on a
Linux desktop.

The AI Engineer hasn't been tried against a live repo yet: pull requests were checked against a
stand-in GitHub with hand-written responses.

## Your data

Everything lives in a Postgres database on your computer. `node scripts/markos.mjs backup` writes
a compressed dump, and runs after each scheduled night shift: on a Mac to iCloud Drive → *MarkOS Backups*
when iCloud is on, otherwise to `backups` in the data folder. It keeps the last 30.
`MARKOS_BACKUP_DIR` picks another folder, for example a synced Dropbox or OneDrive folder. The
scheduled night shift doesn't read your shell's startup files, so for its backups set it where the
schedule sees it: `~/.zshenv` on a Mac, a user environment variable on Windows (`setx`), and on
Linux a line `MARKOS_BACKUP_DIR=…` in `~/.config/environment.d/markos.conf` for the systemd timer
(read when you next log in) or a line at the top of your crontab. Restore with
`node scripts/markos.mjs restore <file>`: it is all or nothing, and posts approved in the backup
come back as drafts to approve again. Secrets in `.env.local` and your X /
LinkedIn connections are never in git or the backups: keep the secrets in your password
manager, and reconnect the accounts after a restore. The same goes for the keys of outside
services (the Support inbox, GitHub, Stripe and Plausible, in `outside-keys.json` in the data
folder): they stay out of the backups, so connect them again after a restore. Backups never hold a
customer email's text either. The calendar file is `calendar/markos.ics` in the data folder,
made from the database. What each role remembers (the lines you applied) is in the database, so
it is in backups too. The AI Engineer's copies of your repo live in
`~/Library/Application Support/MarkOS-engineer` on a Mac, `~/.local/share/markos-engineer` on
Linux, and that same Linux folder inside your WSL2 distro on Windows (`MARKOS_ENGINEER_HOME` picks
another), not in backups. A copy is removed once its pull request is merged or closed, when you
say No to the change, or after 30 days with no open pull request.

The server listens only on 127.0.0.1. Changes through its API need a click in the MarkOS window
(a same-origin request carrying this start-up's nonce). The local token (`local-token` in the data
folder, created on first start) opens only `/api/night`, for the night shift; a script that tries
anything else with it is refused.

## Privacy: what leaves your computer

MarkOS sends no usage data of its own, and it turns off Next.js's telemetry
(`NEXT_TELEMETRY_DISABLED=1`) for every build and start it runs. Your data lives in the database
on your computer. These are the things that do go out, and how to change each:

- **Calls to the AI you pick.** That is the point: prompts (with your product brief, and a digest
  of your code for AIs other than Claude Code) go to Claude Code's servers, or to the provider of
  your API key. Web searches go to the AI that searches (see [Choosing your AI](#choosing-your-ai)).
  A model on your computer (Ollama, LM Studio) keeps prompts on it, but if Claude Code or a
  Gemini, Anthropic or OpenRouter key is also set up, web searches go there.
- **Reading your product's site.** REX reads your site, and the Checker checks its key pages each night.
  This computer fetches those pages itself. With `FIRECRAWL_API_KEY` set, REX reads through
  Firecrawl instead, which gets the address. The r.jina.ai page reader is **off** unless you add
  `MARKOS_JINA_READER=1` to `.env.local`; then, whenever Firecrawl isn't set up or fails, the
  address goes to r.jina.ai first, and this computer reads the page only if that fails too.
  (`MARKOS_DISABLE_JINA_FALLBACK=1`, the old switch, still turns it off.) Settings → Privacy shows
  which are on.
- **Backups on a Mac go to iCloud Drive** (*MarkOS Backups*) when iCloud Drive is on, so they
  survive the computer. To keep them on the Mac, turn on Keep everything on this computer
  (Settings), or set `MARKOS_BACKUP_DIR` to a local folder in `~/.zshenv` (see
  [Your data](#your-data)). On Windows and Linux they stay in the data folder.
- **Dictation.** The mic uses your browser's speech recognition. Chrome sends the audio to Google
  to turn it into text (other browsers may send it to their maker). Typing sends nothing.
- **Only after you say so:** emails and pitches go out through Resend when you click Send; posts
  go to X or LinkedIn at their scheduled time once you've approved them; and the sign-in to
  connect those accounts happens when you start it.
- **The morning brief by email, if you turn it on** (Settings › Connections, off by default): after
  each scheduled night, its text goes through Resend to your own address, which you confirm from
  a link that only works on this computer. It holds the headline, up to 3 decisions, how many
  drafts wait and whether the night finished. It also lists up to 3 questions and gap cards that
  have waited more than a day for you, each listed once (an item can come again after you
  restore an older backup). Text from a customer and anything
  shaped like a key are replaced by "Open MarkOS to read this". Nothing is sent while Paused or after Run now, and
  `MARKOS_KEEP_LOCAL=1` in `.env.local`, or Keep everything on this computer (Settings), turns it
  off.
- **Databases you connect** (Settings → Data connections): MarkOS runs read-only queries against
  them, wherever they are hosted.
- **Your mail server, once you connect Support's inbox** (Settings → Connections): MarkOS signs in
  with the address and app password you gave, over a checked TLS connection, every 15 minutes
  while it runs and on full nights, and reads new mail without changing anything.
- **GitHub and Stripe, once you connect them**: MarkOS's own code reads counts, totals, the
  latest release tag and (for your panel only) the newest issue titles from api.github.com and
  api.stripe.com with the key you gave, read-only, on full nights and when you press Refresh now.
- **Plausible, once you connect it**: MarkOS's own code reads visitors, visits, pageviews, bounce
  rate and average visit for the last 7 and 30 days, and (for your panel only) the top 10 sources,
  from plausible.io or the address of your own Plausible, through Plausible's v1 Stats API,
  read-only. The key goes in a header and the site's name in the address, on full nights and when
  you press Refresh now or Test.
- **Customer emails go to Support's AI.** Each email Support sorts (the one you paste, or one from
  the inbox) goes, with your product's public facts, to the AI Support runs on. MarkOS names that
  provider before you connect or paste; a model on this computer keeps them here.
- **Your notes folder goes to the AI you chose**, if you point a product at one: the executives'
  calls (and a hired Designer, Legal & Compliance or Security) carry a digest of those files to
  their AI. Never to a web search, and never to Support, Community Manager or Recruiter.
- **What the team remembers goes to the AI with that role's own work**: the lines you applied for
  it (up to 1,500 characters), to the AI that role runs on. Never to a web search, never with a
  call that opens files, and never to the Customer team, Support, Community Manager, Recruiter or
  the AI Engineer. Once a week, lines waiting from work that used no outside sources, with the lines
  those roles already keep, go to the AI Myra runs on, so she can pick some for the card.
- **Support's alarm lines in the morning email**, if the email is on: "Support inbox: MarkOS
  couldn’t read it since …" and "A customer has waited more than a day". Code's words only: never
  a customer's name, address, subject or text.
- **The AI Engineer sends your code to Claude, as every Claude Code call does,** if you add it:
  your words for the change, the evidence it started from (a customer's email or a GitHub issue
  included), the files it reads in its copy of your repo, and your tests' failure lines.
  Engineering's review then sends the change's diff to the AI Engineering runs on. A change goes
  to GitHub only when you click Open pull request.
- **Installing and building.** `npm install` downloads packages from npm (the database too). The
  installer downloads PostgREST from its GitHub release and checks it against a pinned sha256
  before using it. The build needs no network: MarkOS uses the computer’s own typeface (SF on a
  Mac, Segoe on Windows, the desktop’s sans on Linux), so nothing is fetched from a font host.

So "nothing leaves your computer" is not a claim MarkOS makes, even on a local model: the page
reads, the backups on a Mac and dictation above still apply. What it does promise is that your
prompts stay on your computer with a local model and no other AI set up, and that nothing is sent
or posted without your approval.

## The executive team

| Exec | Owns | Works from |
|---|---|---|
| **Chief of Staff** (Myra) | Routes your instructions; answers questions about MarkOS's own records, like how much is stuck, overdue or waiting on you; writes the morning brief | Every report, every task |
| **CMO** | The marketing team below, rotating through products | The web, the approved strategy |
| **Data** | Real numbers straight from your product databases (read-only SQL), data quality | Each product's database, via a read-only login you create (Settings → Data connections) |
| **CFO** | Pricing, unit economics, runway | Pricing in your code and numbers you enter. Never invents revenue |
| **CPO** | What shipped; what to announce; where marketing over-promises | The repos (read-only) |
| **CTO** | Repo health: unfinished work, pending migrations, risks; bugs and broken pages | The repos (read-only), the live page checks' issues, web search to look at your live pages |
| **Sales** | Design partners, customers, colleges, partners, each with a source; drafts pitches | The web, the pipeline |

Quality checks and Platform are no longer separate seats: live page checks are part of the
**Checker**, which looks at your live pages every night (code, no AI) and files what's broken as
issues, and bugs go to the CTO. Questions about MarkOS itself (failed tasks, AI errors, slow or
costly steps) go to Myra, who answers from MarkOS's own records. The **Customer team** (reports to the Chief of Staff) drafts
check-ins and interview invites to people you added. It also turns conversations you
paste in into bugs, feature asks and customer quotes, and sends each to whoever can act
on it.

**One place to type work for the team: the Ask bar.** Each ask gets a thread in Asks: who
took each part, what came back, and What happened, which shows each step and each AI call.
MarkOS removes keys, email addresses and phone numbers it recognises from these step records
and deletes them after 30 days. The night shift's log and the AI call log are kept longer.

**When no one on the team can do something**, you get a card in Needs you for each part,
with your choices, like doing it yourself or getting a draft checklist. The rest of the ask still runs.

**Voice.** The Ask bar takes dictation (Chrome speech, in six languages, with three kinds
of English: pick yours next to the mic).

**Light or dark.** MarkOS starts in light mode. The sun/moon button at the top right
switches, and your choice is remembered.

**Myra is your Chief of Staff.** MarkOS doesn't book meetings: an ask that needs one
comes back to you as a card in Needs you, since no one on the team can book meetings yet.

Every exec carries a **skill**: a playbook distilled, with credit, from the best
operators in its field. Its reports run that skill on **analytics the code
counts**, which compare this week with last and list what isn't happening. From that,
each exec proposes **moves**. See Team & skills.

**What runs on its own, and what waits for you.** Internal work runs without you:
research, plans, drafts, revisions, reports, and work one exec hands to another (one
hop only, never a chain). Anything public waits for your one-tap OK:
- approving a post is your OK to publish it at its scheduled time; if the AI rewrites it
  after that (or you restore an earlier version), it waits for your OK again, while your
  own edits keep it
- an email or pitch goes out only when you press Send, to an address you confirmed; the one
  email that goes by itself is the morning brief to your own confirmed address, if you turn it on

**The night shift** reads any new product, works your queued instructions first,
gives two products (the longest-waiting) a full marketing and prospecting pass,
collects every exec's report, and then writes the brief. It fits a Claude plan:
- a nightly cap, checked before every AI call (not only between steps), stops the shift
  cleanly; each task and report in it also has its own cap
- if the plan's usage limit resets before morning, the shift waits for the reset and
  carries on
- otherwise it stops, and the brief says what didn't happen
- on a team running on another AI, which only borrows Claude Code to search, a usage limit
  skips just the steps that needed it (an instruction you queued stays queued for the next
  run); the rest of the night goes on

## How a launch works

```
REX research ──► SAGE strategy ──► you approve / edit / ask for a revision
                                        │
          ┌──────────────┬──────────────┼───────────────┬─────────────┐
        NOVA           QUINN          REACH        ECHO / MAX / IVY   (parallel)
      content      search & AI     distribution   (only if switched on)
          └──────► PIXEL creative (from NOVA's posts)
                                        │
                      ARIA reviews everything; sends back what must change
                                        │
                     Approvals · Today · export · weekly PULSE review
```

| Agent | Does | Runs |
|---|---|---|
| **REX** | Reads your site, searches the live web: competitors, pricing, pains, where your audience gathers | Every launch |
| **SAGE** | Positioning, audience, voice, channels, hero move, 90-day plan — **paused for your approval** | Every launch |
| **NOVA** | A dated content calendar, one platform per call, from the approved voice | After approval |
| **QUINN** | Real search phrases and questions; how to show up in Google and AI answers | After approval |
| **REACH** | Real communities, creators, publications, podcasts — each with a source link — and outreach drafts | After approval |
| **PIXEL** | Visual system from your brand colours; image prompts for NOVA's posts | After NOVA |
| **ECHO** | Launch story and press release | Only when "announcing a launch" |
| **MAX** | Ad campaign drafts within your budget and currency (nothing is ever spent) | Only with an ad budget |
| **IVY** | Sourced investor targets and narrative | Only when "currently raising" |
| **ARIA** | Reviews every draft; code checks + judgement; one targeted revision | Every run |
| **PULSE** | Weekly review from real activity and your numbers; proposes strategy changes for you to approve | On demand |

## What the tests check

- **Sourced or labelled.** A citation is kept only if the web search actually returned
  that page; anything else shows as *unverified*, and work done without a web search shows
  *not confirmed from a source*. A contact email is kept only if it
  appeared in a page the search read.
- **Valid output.** Every agent's output is defined once as a zod schema
  (`lib/engine/schemas.ts`), enforced on the model's reply, validated, and repaired once
  if needed. Pages render from the same schema.
- **Nothing silent.** A run that couldn't do something says so (warnings on the run).
  Stop really stops. A cancelled run can't later show "completed".
- **Your edits win.** Approved or edited items are never overwritten by a re-run;
  every change keeps the previous version. Rejecting with a reason teaches every agent
  (house rules).
- **Never sends on its own.** Outreach needs an address you confirmed, no placeholders,
  and a configured sender.
- **Usage is visible and capped.** Every AI call is recorded (`llm_calls`). Each run and
  each night has a cap (Settings), measured as API-equivalent value and checked before
  every AI call. On Claude Code nothing is billed per call, and local models cost nothing.
  A call whose price MarkOS can't compute (all API keys but Gemini, the Anthropic API and
  OpenRouter, and models those report at $0) is shown as "price unknown", never $0. The
  dollar cap can't count it, so the night's 40-call and 5-hour limits hold it instead, and
  Settings says so. Set a spend limit with the provider too.
- **Numbers are real or blank.** Exec reports take numbers only from facts gathered by
  code (git, the database) or that you entered. A number with no basis is removed.

## Development

On any system: `node scripts/markos.mjs start` brings up the database once, then the commands
below work. On an Apple Silicon Mac, make sure `node` is the arm64 build (`node -p process.arch` prints
`arm64`). An x86 Node under Rosetta works but is slow and can break the CSS build.

MarkOS turns Next.js telemetry off when it builds or starts the app. The commands below run Next
directly, so set `NEXT_TELEMETRY_DISABLED=1` in your shell to keep it off there too.

```bash
node scripts/native-db.mjs start                   # start the database (MarkOS does it on open)
node node_modules/next/dist/bin/next dev --port 3001 -H 127.0.0.1   # this computer only, never the network
node node_modules/vitest/vitest.mjs run             # unit + integration tests (fake AI, local DB)
EVAL_PRODUCT="Your product" node node_modules/vitest/vitest.mjs run tests/eval-launch.test.ts   # real launch, real AI
node scripts/markos.mjs night                      # a night shift now, the way the schedule runs it
```

```
lib/llm/            provider-neutral AI layer (Claude Code default; Gemini, Anthropic API, any OpenAI-compatible API, Ollama), ledger, caps
lib/engine/         brain (shared brief), agents, ARIA review, orchestrator, items, schemas
lib/engine/execs/   the executive team: roster, facts, reports, tasks, Chief of Staff, intake, night shift
lib/social/         posting approved content to X / LinkedIn
app/(dashboard)/    Today, Approvals, Research, Strategy, Content, Distribution, Search, …
supabase/migrations the schema, then one file per later change (applied at start)
scripts/            markos.mjs (install, open, start, stop, night shift, backup; every system), uninstall.mjs, native-db.mjs (the database),
                    paths.mjs (per-system folders); Mac extras: make-desktop-app.sh, night-shift.sh, lib-start.sh
```

## Licence

Apache-2.0. See [LICENSE](LICENSE). MarkOS is one of [Priberry](https://priberry.com)'s ten free, open-source tools:

- **[Launch Blockers](https://greenlit.priberry.com/blockers/)**: the leaks AI-built apps ship, checked in your code. `npx launch-blockers check`
- **[Rolelock](https://github.com/priberry-data/rolelock)**: can your users raise their own role? Finds two holes in Supabase apps: signed-in users who can raise their own role, and edge functions that use the secret key with an id from the request. `npx rolelock@0.1.2 ./my-app`
- **[Meterlock](https://github.com/priberry-data/meterlock)**: can a stranger run up your AI bill? Finds the paid AI calls anyone could reach without a sign-in, a limit or a spending cap. `npx github:priberry-data/meterlock#v0.1.1 check ./my-app`
- **[Data Map](https://github.com/priberry-data/datamap)**: what personal data does your app hold, and who can read it? Reads a Supabase or Firebase project on your computer and draws a map, with a fix for every open place. `npx @priberry/datamap ./my-app`
- **[Package Guard](https://github.com/priberry-data/pkgguard)**: is that package real, and is it malware? Checks npm and PyPI packages before they are installed, by you or by your coding agent. `npx @priberry/pkgguard check`
- **[Greenlit](https://greenlit.priberry.com)**: what a stranger can see in your live app. `npx greenlitlab yourapp.com`
- **[Snapshot](https://github.com/priberry-data/snapshot)**: if your database vanished, could you get it back? Encrypted backups of a Supabase or Postgres database in storage you own, restored once to test them. `npx @priberry/snapshot doctor`
- **[Crumple](https://crumple.priberry.com)**: a crash-test lab for AI coding agents. `npx crumplelab attack`
- **[Tare](https://tare.priberry.com)**: where your coding agent's tokens go. `npx tarelab`
- **MarkOS**: an AI exec team on your own computer. `git clone https://github.com/priberry-data/markos && cd markos && ./install.sh`
