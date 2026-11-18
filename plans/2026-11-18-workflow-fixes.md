# Plan: fix Canto's 7 workflow problems (2026-11-18)

Source folder: this `tidepool` folder. Installed app: `%LOCALAPPDATA%\Programs\Canto` (port 4517).
Rules for every phase:
- Never write Canto data JSON with PowerShell (BOM). Use node.
- Never touch the user's vault, and above all never `My Drive\Obsidian\Năm 3` (just restored by the user).
- After each phase: `node --test test/*.test.js` must pass, then deploy (robocopy lib/test/public, copy server.js,
  stop the 4517 listener, `Start-Process node server.js -WindowStyle Hidden` in the install folder, check
  `http://127.0.0.1:4517/` returns 200), then commit.

## Phase 0 — Git setup (5 min)
0.1 `tidepool` is not its own git repo (the repo found is the whole home folder, with no commits). Run
    `git init` inside `tidepool`, add a `.gitignore` (node_modules, data/, *.log), and make a first commit of
    the current state: "Baseline before workflow fixes".

## Phase A — Quick wins (about 1 hour)
A1 Repeat-call guard (problem 3). In `server.js` `runTool`: keep a per-turn map of `name + JSON(args)` ->
   result for `list_dir`, `read_file`, `search_files`, `run_command`, and MCP read tools. Clear the map whenever
   `write_file`, `edit_file`, or any `run_command` that is not a repeat runs. On an exact repeat, do not run the
   tool; store a part with status `ok` and result `[Canto: you already ran this exact call at step N in this
   turn. Its result is above. Use it instead of running it again.]`.
   Test: new `test/repeat-guard.test.js` for the key/clear logic (put the logic in `lib/repeatguard.js`).
A2 Wrap-up at the step cap (problem 4). In the main loop, when `steps` reaches `MAX_STEPS`, instead of throwing
   at once: run one more `modelStep()` with a flag that adds to the last user message: "Tools are off now.
   Write what is done, what is not, and the next step." Any tool call in that reply is ignored. Then show the
   notice `Stopped after 30 tool steps. Send "continue" to keep going.` as a notice, not an error.
   Test: unit-test the helper that builds the wrap-up note.
A3 Keep the user's request (problem 6). In `lib/contextsize.js` `fitMessages`: also never drop the request
   message that `trimLine` (lib/markers.js) points to. Drop the oldest messages after it first, then before it.
   Pass the index in from `modelStep`. Test: a fit where the request is the oldest message keeps it.
A4 Long-script rule (problem 7). In `lib/tools.js` `TOOL_DOCS` (the `run_command` line), add: "For a script
   longer than about 20 lines, write it to a file with write_file first, then run the file." Test: TOOL_DOCS
   contains the rule.
Commit: "Phase A: repeat guard, wrap-up step, keep request, long-script rule".

## Phase B — Job checklist (about 2 hours)
B1 New `lib/jobs.js`: a job file per chat at `data/jobs/<chatId>.md` with a title, a checklist
   (`- [ ] item` / `- [x] item`), and a `## Notes` section. Functions: `startJob`, `addItems`, `tickItem`,
   `addNote`, `readJob`, `jobSummary` (counts + next 5 open items + the notes, capped at 4,000 characters).
   Written with node `fs`, UTF-8, no BOM.
B2 New tool `job` in `lib/tools.js` with actions `start {title, items[]}`, `add {items[]}`,
   `done {item}`, `note {text}`, `show {}`. It works even with no folder connected (it writes only to
   Canto's data folder). Add it to TOOL_NAMES and TOOL_DOCS, with the rule: "For a job with more than about
   5 files or sources, start a job checklist first, do a few items per turn, and tick each one when it is
   saved."
B3 In `server.js` `systemText()`: when the chat has a job file, add `jobSummary` to the system prompt, so
   every step and every "continue" sees what is done and what is next.
B4 Auto-start: in `routeTurn`, when `manySources(text) >= 3`, add a notice and a system line telling the
   model to start a job checklist before reading.
B5 Side panel: in `public/` (where the team card lives, `teamcard.js` pattern), show the job's title, done/total
   and the next 3 items. Read from a new `GET /api/chats/:id/job`.
B6 Deleting a chat also deletes its job file and `data/jobs/<chatId>/` folder.
Tests: `test/jobs.test.js` (start/add/tick/note/summary cap, delete), and the tool's argument checks.
Commit: "Phase B: job checklist".

## Phase C — Smaller context (about 1 hour)
C1 In `lib/markers.js` `toModelMessages`: within the current request (from `trimLine` on), tool results older
   than the last 8 tool steps are cut with `trimOldResult` (1,500 characters). The newest 8 stay whole.
C2 Before results get cut, the model must have a chance to save them: add to TOOL_DOCS / the job rule "After
   reading a file, write its key points with job note before moving on; old results are shortened after 8
   steps."
C3 Keep the prompt cache working: the cut point moves only every 8 steps (cut in blocks of 8), so the sent
   text stays the same for 8 steps at a time.
Tests: with 20 tool steps after the request, the oldest 8-16 are cut and the newest stay whole; blocks move
in steps of 8.
Commit: "Phase C: shorter old results within a turn".

## Phase D — Team workers save findings (about 1 hour)
D1 In `lib/teamrun.js` `workerToolAllowed`: allow `write_file` only when the path is inside
   `data/jobs/<chatId>/findings/`. Everything else stays read-only.
D2 Worker prompt: "Save your findings to findings/part-N.md with write_file, then give a short report that
   names the file."
D3 The lead's team block lists the findings files and their sizes; the lead reads them with `read_file`
   (allow that folder as an extra read root for the lead).
Tests: worker write inside findings allowed, outside refused (vault path, `Năm 3` path, `..` escapes).
Commit: "Phase D: team workers save findings files".

## Phase E — Final test (about 1 hour, mostly waiting)
E1 Make a test folder `C:\Users\LazyMoon\Documents\Canto-test\ML1` (outside the vault). Never write to
   `My Drive\Obsidian` or `Năm 3`.
E2 New Canto chat with only that test folder connected. Ask it to read the Machine Learning 1 Drive folder
   (about 20 files) and write one lesson note per lecture into the test folder.
E3 Send "continue" as needed. Pass if: a job checklist exists, every item gets ticked, no turn repeats the same
   read call, any 30-step stop ends with a written wrap-up, and the run ends with lesson files in the test folder.
E4 Check the vault: no file in `My Drive\Obsidian` changed during the test (compare LastWriteTime before/after).
E5 Update the memory note `canto-app.md` with what changed.
