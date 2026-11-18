# Plan: Canto workflow that loops until the result meets the standard (2026-11-19)

Goal: big jobs (first case: building a course from links) end only when an independent review says the
output meets a written standard. Blocked sources are unlocked or brought to the user once. Images get read.

Source folder: this `tidepool` folder (own git repo). Installed app: `%LOCALAPPDATA%\Programs\Canto` (port 4517).
Rules for every phase (same as the 2026-11-18 plan):
- Never write Canto data JSON with PowerShell (BOM). Use node.
- Never write to the user's vault (`C:\Users\LazyMoon\My Drive\Obsidian`), above all `Năm 3`. Reading the vault is
  allowed only in Phase 1 and Phase 9 (to build and to score against the standard).
- Never type, store or log a password. Sign-in is always done by the user in a visible browser window.
- After each phase: `node --test test/*.test.js` passes, deploy (robocopy lib/test/public/tools, copy server.js,
  restart the 4517 listener, check `http://127.0.0.1:4517/` = 200), commit with the Co-Authored-By line.
- If the code does not match what a step expects, stop and report instead of improvising.

Decisions (from the 2026-11-19 question round, all accepted):
PaddleOCR first, EasyOCR backup, Gemini Vision only for slides OCR can't read · slides to images via PowerPoint ·
first standard = "course" from the DPV course, user approves it · writer DeepSeek V4 Pro, reviewer Opus in a fresh
context, free models only extract, fallback goes up (Opus) never down · clarify-and-plan for big jobs, automatic
replanning after a failed review · stop after 3 rounds with no new passed checks · rounds run on their own ·
saved browser profile with user sign-in in a visible window, drop folder as backup, API connectors later ·
one blocker card with buttons · final test Marketing then DPV into the test folder, scored against the vault.

## Phase 1 — The standard (about 45 min; done by the main session, not fast-worker)
1.1 Read the DPV course in the vault (read-only): Course Map, M00, 3 sample modules, Glossary, Cheat Sheets,
    Final Assessment, Wrap-up. Also read the vault manual `_CLAUDE.md` for course conventions.
1.2 Write `data/standards/course.md`: a list of checks. Each check has an id (C01…), a kind (`structure` = code can
    check it, `judged` = the reviewer decides), what passes, and why. It covers: course map; one module per
    lecture/chapter of the sources; module sections; source citations; worked examples and practice; glossary;
    cheat sheet; final assessment; wrap-up; no content from memory without a "not from the sources" flag; every
    readable source used; figures where the source has them; language and style rules.
1.3 Score the user's real DPV course with the structure checks by hand, as a sanity check: it must pass them.
1.4 STOP: the user reads and approves or edits the standard before Phase 2.

## Phase 2 — Review engine (about 2 h)
2.1 `lib/standards.js`: load and parse `data/standards/<name>.md` into checks. Tests.
2.2 `lib/review.js`: `structureChecks(standard, outputDir)` runs the `structure` checks in code (files exist,
    headings present, citation pattern present, glossary/cheat sheet/assessment exist). Tests with temp folders.
2.3 `lib/review.js`: `judgedReview(...)` calls the reviewer model in a fresh context: the standard, the job's source
    inventory, the output files (capped per file), and source excerpts for the files it judges. It must answer JSON
    `{checks:[{id, status: pass|fail|blocked, file, gap, fix}]}`. Parse and validate; a bad answer is retried once,
    then the review is marked failed (not passed). Tests with a fake provider.
2.4 Scorecard: the job file gets a `## Scorecard` section: round number, each check's status, gap and fix, and the
    tokens spent so far. `jobSummary` includes the failed and blocked checks. The side panel strip shows
    "Round N · X/Y checks passed".
Commit: "Phase 2: review engine and scorecard".

## Phase 3 — Models by role (about 1 h)
3.1 Settings: `roles: {writer: [...], reviewer: [...], extractor: [...]}` with defaults
    writer = [api-deepseek:deepseek-v4-pro, claude:opus], reviewer = [claude:opus], extractor = the current free
    reading crew. Editable through `PATCH /api/settings`.
3.2 In a chat with a job, the main loop uses the writer list; team workers use the extractor list; the review uses
    the reviewer list. Fallback only moves along the same list. When the list is used up, the job pauses with a
    notice ("No writer model can run now…"); it never drops to a smaller model.
Tests for list selection and the no-downgrade rule. Commit: "Phase 3: models by role".

## Phase 4 — Clarify and plan (about 1.5 h)
4.1 Job states in the job file: `planning → approved → working → reviewing → (working | asking | done | stopped)`.
4.2 When a request is step 7 or starts a job, the first turn is told: ask one round of numbered questions with a
    recommended answer each, then show a plan and a proposed checklist, then stop. Work tools (write/edit/run and
    MCP non-read tools) are refused while the state is `planning`, with a clear message.
4.3 The job strip gets an "Approve plan" button (and the user can also reply "yes"/"all yes"). Approval sets
    `approved` and starts the work.
Tests for the state rules and the tool refusal. Commit: "Phase 4: clarify and plan".

## Phase 5 — The loop (about 2 h)
5.1 When every checklist item is ticked, the state becomes `reviewing` and the review runs (Phase 2).
5.2 All pass → `done`, a final card with the scorecard. Failed fixable checks → their `fix` lines are added as new
    checklist items, state `working`, next round. Blocked checks → state `asking` (Phase 7).
5.3 Lock passed work: files that passed every check that names them are recorded as locked; write_file/edit_file on
    a locked file is refused ("this file passed review; fix only what the gap report names").
5.4 Stop rule: 3 rounds in a row with no newly passed check → state `stopped`, show the scorecard and tokens spent.
5.5 Rounds run on their own: the server starts the next turn itself (an internal "next round" message, shown small
    in the chat), within the chat's permission mode. A tool approval, a blocker, Stop, `done` or `stopped` pauses it.
Tests: state machine, lock rule, stop rule (pure logic). Commit: "Phase 5: review loop".

## Phase 6 — Source inventory and access layer (about 2.5 h)
6.1 `lib/access.js` `classify(url, status, finalUrl, text)` → `open | needs-login | no-permission | bot-wall |
    unreadable | gone`, from generic signals: 401/403, redirects to login hosts (login.microsoftonline.com,
    accounts.google.com, github.com/login, and any URL with /login, /signin, /sso, /oauth), sign-in page words in
    English and Vietnamese ("Sign in", "Đăng nhập", "Request access", "Yêu cầu quyền truy cập"), captcha words,
    404/410, and almost-empty listings. Tests with saved sample pages.
6.2 The job file gets a `## Sources` section: every link and file, its state, and how it was resolved. Fetch and
    browser tool results in a job chat are classified and recorded automatically.
6.3 Saved browser profile: change the `browser-full` connector to use `--user-data-dir <data>/browser-profile`
    instead of `--isolated` (keep `--headless`). Add `POST /api/access/signin {url}`: stops that connector, opens a
    visible Chromium with the same profile at the URL for the user to sign in, and restarts the connector when the
    window closes. Canto never fills in the login form.
6.4 Resolve order for a blocked source: public route (export/embed/raw links already known to work) → saved browser
    profile → drop folder `data/jobs/<chat>/drop/` (added as a read root). `bot-wall` and `no-permission` go straight
    to the drop folder. `unreadable` goes to OCR (Phase 8).
6.5 Registry `data/access.json` (written with node): domain → what worked last time. Used first next time.
Commit: "Phase 6: source inventory and access layer".

## Phase 7 — Ask you once (about 1 h)
7.1 When the job has blocked sources and nothing else it can do, or at the end of a round, Canto posts one blocker
    card listing every blocked source with buttons: "Open sign-in window" (calls 6.3), "Files are in the drop folder",
    "Skip this source". Work on other items carries on until then.
7.2 A button press records the answer in the job file and resumes the loop. "Skip" marks the matching checks as
    `blocked by user choice`, not failed.
Tests for card contents and answer handling. Commit: "Phase 7: one blocker card".

## Phase 8 — Reading images (about 2 h)
8.1 A separate Python environment under `<install>/tools/ocr/venv` (do not touch Anaconda base). Install PaddleOCR
    (PP-OCRv5, Latin recognition model with Vietnamese, CPU build first) and EasyOCR with `vi` + `en` as backup.
    Record exact versions in `tools/ocr/requirements.txt`.
8.2 `tools/ocr/ocr.py <file>`: `.pptx`/`.ppt` → each slide to PNG through PowerPoint COM; `.pdf` pages and images
    as they are → PaddleOCR → if it fails, EasyOCR → Markdown per slide/page. A slide with under ~20 characters of
    text is marked `needs-vision`.
8.3 New Canto tool `read_images {path}`: runs the script (results cached by file hash in `data/ocr-cache/`), then
    sends `needs-vision` slides to Gemini Vision with the existing GEMINI_API_KEY for a description, marked
    "described by a vision model". Sources classified `unreadable` use it automatically.
8.4 Tests: the Node side with a fake script; one real smoke test on a small Vietnamese+English sample image made
    for the test (checks that "Đăng nhập" comes back with diacritics).
Commit: "Phase 8: read images".

## Phase 9 — Final test (about 2 h, mostly waiting)
9.1 Baseline: score the user's real Marketing and DPV courses with the standard (read-only).
9.2 Run "Marketing" from its Drive link into `Documents\Canto-test\Marketing` with the full workflow. Then DPV
    (SharePoint + GitHub) into `Documents\Canto-test\DPV`; the user signs in to the NEU account when the card asks.
9.3 Pass if: the job reaches `done` (or `stopped` with an honest scorecard), its score is at least 90% of the vault
    baseline on the same standard, every source is either used or listed as blocked with the user's answer,
    image slides were read, and no vault file changed (compare file times before/after).
9.4 Update the memory note `canto-app.md`.

Order and time: 1 (stop for approval) → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9. About 14–15 hours of building plus the test.
Phase 8 does not depend on 2–7 and could be built at the same time in a separate session.
