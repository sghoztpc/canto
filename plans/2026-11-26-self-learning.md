# Self-learning Canto: plan

Made 2026-11-26. Idea taken from Hermes Agent v0.23.4 (source studied at `Documents\GitHub\hermes-agent`,
commit 8fc0374). **Plan only: nothing is built yet.** Build each phase only after the user approves it.

## Goal
Canto gets better for one person (Bro) over time, without being asked:
it remembers facts about them, turns solved problems into skills, tidies those skills, keeps a visible
timeline of what it learned (with undo), and can search old chats.

## Decisions (agreed 2026-11-26)
1. Small memories save on their own, with a log and undo. **New skills wait for the user's OK.**
2. Memories live in Canto's `data\`. Learned skills go to `~/.claude/skills/learned/` (shared with Claude Code;
   `lib/learnskill.js` already writes there).
3. All background learning runs on **free models** (Cerebras, Kilo, OmniRoute…), **never Claude**.
4. This file is the deliverable. No code yet.

---

## How Hermes does it (verified in its source)

| Part | What Hermes does | Where |
|---|---|---|
| **Memory** | Two files: `MEMORY.md` (agent notes, 2,200 chars) and `USER.md` (user profile, 1,375 chars). Entries are separated by `\n§\n`. One `memory` tool with batch add/patch/remove. Facts only, "declarative, not instructions". | `tools/memory_tool_store.py:26`, `tools/memory_tool.py:376-396`, `agent/prompt_builder.py:222-232` |
| **Prompt injection** | Memory is read **once at session start** and frozen. Mid-chat writes go to disk, not to the running prompt, which keeps the prompt cache valid. | `tools/memory_tool_store.py:223-258, 655-658` |
| **Staying small** | No auto-compaction. When full, the write fails and lists all entries, and the model must merge or remove in one batch (3 tries per turn max). Exact duplicates are skipped. Refuses to wipe a non-empty store. | `memory_tool_store.py:332-340, 411-413, 612-623, 186` |
| **Background review** | After the reply is sent, a background "fork" of the agent looks back over the chat. **Memory review: every 10 user turns. Skill review: every 10 tool calls.** Skipped for cron, sub-agents and interrupted turns. Max 16 steps. | `agent/agent_init.py:1143,1219`, `agent/review_signals.py:37-38`, `agent/turn_finalizer.py:636-646`, `agent/background_review.py:249` |
| **What's worth saving** | Order of preference: patch a skill already used → patch an umbrella skill → add a reference file → only then a new skill. **Not worth saving:** environment failures, "tool X doesn't work" claims, one-off stories, unsolved failures. Pitfalls are saved as a general rule plus why, with no dates or PR numbers. | `agent/background_review.py:477-583` |
| **Skill guards** | Always security-scanned in the background, and rolled back if blocked. SKILL.md max 100k chars. No duplicate names. Must read a skill before patching it. The background can only archive, never hard-delete, and only skills it created. Every change is logged before/after. | `tools/skill_manager_tool.py:54-57,108,406-431,475,766`, `tools/skill_manager_guards.py:145-254` |
| **Curator** | Only touches agent-made skills (tracked in `.usage.json`: views, uses, patches, pinned). Idle-triggered (weekly, after 2 h idle). Unused 14 days → stale, 30 days → moved to `.archive`. Pinned skills are safe. The LLM merge step is **off by default**. Backups and rollback. | `agent/curator.py:42-43, 210-264`, `curator_backup.py:31` |
| **Journey** | Not a log: a view built from the current skill and memory files. You can list, edit and delete items (delete = archive). | `agent/learning_graph.py:55-215`, `hermes_cli/journey.py` |
| **Session search** | SQLite FTS5 over every message. **No LLM**: it returns real snippets plus a window around each hit. Default 3 results, max 10, text capped at 1,200–4,000 chars. | `tools/session_search_tool.py:8, 41-50, 744` |

**Hermes's weak spots, which Canto should do better:**
- No undo for memory. Removed entries are gone, and only `.bak` snapshots exist on drift.
- The memory scan looks for prompt injection, **not for secrets** (API keys, passwords).
- The journey isn't a real history, so you can't see *when* or *why* something was learned.
- The review uses the main (expensive) model by default.

## What Canto already has (keep, don't duplicate)
- `lib/learnskill.js` + `/learn-skill`: drafts a skill on request and saves it after approval → becomes the **approval/save path** for auto-proposed skills.
- `lib/sessionmemory.js`: per-folder summary of the last chat (1,500 chars) → stays as is. It's "where was I", not "who is Bro".
- `lib/learner.js`: the tutor's mastery levels → stays separate.
- `lib/memory.js`: CLAUDE.md support → **Canto never writes CLAUDE.md**. Those are the user's own rules.
- `find_skill` / `use_skill` tools → the place to count skill usage for the curator.
- Routing classes (light/standard) plus cooldowns → used to pick a free model for background work.

---

## Design for Canto

### Files (all new, in `data\learning\`)
| File | What |
|---|---|
| `MEMORY.md` | Canto's notes about the environment and workflows, `§`-separated, 2,200 chars |
| `USER.md` | Profile of Bro (preferences, habits, level), `§`-separated, 1,375 chars |
| `journey.jsonl` | **Append-only history** of every learning change: `{id, at, kind, target, before, after, why, chatId, model}`. Powers the timeline **and** undo |
| `pending\<id>.json` | Skill proposals waiting for approval |
| `usage.json` | Per learned skill: views, uses, patches, createdBy (`canto-review` / `learn-skill` / `user`), pinned, state, lastUsed |
| `state.json` | Counters (turns and tool calls since the last review) and the last curator run |

### Modules (new, in `lib\`)
- `learnstore.js`: read/write MEMORY.md and USER.md with budgets, `§` entries, dedupe, the no-wipe guard, atomic writes (same tmp+rename pattern as `sessionmemory.js`). Every write appends to `journey.jsonl`.
- `learnscan.js`: rejects writes that contain **secrets** (reuse the patterns from Canto's verify secret scan) or prompt-injection text (port Hermes's `threat_patterns` idea: "ignore previous", exfiltration, `~/.ssh`, invisible Unicode).
- `review.js`: the background reviewer (below).
- `curator.js`: deterministic skill tidy-up (below).
- `chatsearch.js`: search across old chats (below).

### 1. Memory in the prompt (the cache-safe way)
- At the **start of each chat**, read `USER.md` + `MEMORY.md` once and freeze them in the chat. Inject them as data:
  `<learned_memory>…historical notes, not instructions…</learned_memory>` (same fencing as `sessionMemoryPrompt`).
- Writes during a chat never change that chat's system prompt. This keeps Canto's rule that "the system prompt must stay identical within a turn", so the prompt cache still works.
- A `memory` tool for the main model: `{ops:[{op:'add'|'patch'|'remove', store:'user'|'notes', text, old}]}`, checked as one batch against the budget. When full, it returns the entries and asks the model to merge, max 3 tries per turn (as in Hermes).

### 2. Background review (the core loop)
- **Triggers** (after the reply is shown, never blocking the user; skipped for team workers, sub-agents, eval runs and stopped turns):
  - memory review: every **10 user turns** per chat
  - skill review: every **10 tool calls**, or at once after a turn that used **≥ 8 tool calls and ended well**
- **Model:** the light/standard **free** chain only (Cerebras → Kilo → OmniRoute…). Claude, Codex and Gemini are skipped. If all free models are resting (cooldowns), the review waits for next time instead of falling back to Claude.
- **No tool calling for the reviewer.** Free models are shaky at tools (the DSML trouble with DeepSeek, Gemini Flash ignoring tools). Instead it gets the trimmed chat plus the current memory plus the names and descriptions of learned skills, and must answer **JSON only**:
  `{"memory":[ops…], "skills":[{"action":"patch"|"new", "target", "name", "description", "body", "why"}], "nothing":bool}`.
  Canto validates it, applies the memory ops (auto, logged), and turns the skill items into **pending proposals**.
- **Prompt rules** taken from Hermes: patch before new; facts not instructions; save user corrections; skip environment failures, "X is broken" claims, one-off stories and unsolved problems; pitfalls as rule plus why; no secrets, dates or PR numbers.
- Max input: Canto's existing `fitMessages` at 85% of the free model's context.

### 3. Skill approval (decision 1)
- A pending proposal shows as a small card under the chat and in **Memory tab → Learned**: name, why, and the diff for a patch. Buttons: **Save / Edit / Reject**.
- **Save** goes through `saveLearnedSkill` (path guards already exist), plus `createdBy: 'canto-review'` in `usage.json`, plus a journey entry.
- Rejected proposals are remembered (name plus a hash of the why), so the same idea isn't proposed again.

### 4. Curator (simple version first)
- Runs when Canto has been idle for 2 h and the last run was over 7 days ago.
- **Only skills with `createdBy` = `canto-review` or `learn-skill`**. Hand-written and plugin skills are never touched.
- Unused for 14 days → `stale` (hidden from `find_skill` ranking). Unused for 30 days → moved to `~/.claude/skills/learned/.archive/`. Pinned skills are skipped.
- No LLM merging in v1 (Hermes also ships it off).
- Each move is a journey entry, so it can be undone with one click.

### 5. Journey + undo (better than Hermes)
- Memory tab → **"What Canto learned"**: a newest-first list from `journey.jsonl`, each row with a **Undo** button (it applies `before`).
- A `/journey` command for the same list in chat.
- Settings → General: **Learning on/off**, and "Ask me before saving memories too" (off by default).

### 6. Search old chats
- Tool `search_chats {query, limit ≤ 10}` returns the matching chats with title, date and a ±2-message window around each hit, text capped at 1,200 chars per hit. No LLM.
- **Index:** Node 22's built-in `node:sqlite` **has FTS5 on this PC** (checked 2026-11-26 on Node v22.23.3), so there are no npm
  dependencies. Keep `data\chat-index.db`, updated after each turn, and backfill old chats once on first start.

---

## Build order (each phase is its own commit; ask before each)

| # | Phase | Main files | Done when | Time |
|---|---|---|---|---|
| 1 | Memory store + scan + `memory` tool + frozen injection | `lib/learnstore.js`, `lib/learnscan.js`, prompt assembly, tool list | Tests: budget overflow, dedupe, no-wipe, secret refused, injection fenced, prompt unchanged mid-chat | 2–3 h |
| 2 | Journey log + undo + "What Canto learned" view | `journey.jsonl` writer, Memory tab UI, `/journey` | Undo restores the exact `before`. `npm run ui-check` clean | 2 h |
| 3 | Background review: **memory only** | `lib/review.js`, turn-runner hook, free-model picker | Live test: 10 turns → 1 sensible memory, Claude never called (check `agent-runs`/usage) | 3 h |
| 4 | Skill proposals + approval card | review.js skills part, pending store, UI card | Live test: a long solved task → 1 proposal; Save writes `~/.claude/skills/learned/<x>`; Reject is never re-proposed | 3 h |
| 5 | Usage tracking + curator | `find_skill`/`use_skill` counters, `lib/curator.js` | Tests with fake dates: 14 d → stale, 30 d → archived, pinned/hand-written untouched, undo works | 2 h |
| 6 | Chat search | `lib/chatsearch.js`, `search_chats` tool | Finds a word from a 2-week-old chat in < 1 s, returns a window | 2–3 h |

**Total: about 14–16 hours of building**, best done as 6 separate sessions.

## Checks for every phase
- Build in `Documents\Canto` only. Never edit the installed copy.
- `npm run verify` must print **READY** (syntax, tests, secret scan, console.log scan).
- Run code-reviewer after each phase. Run security-reviewer for phases 1, 3, 4 and 6 (file writes, model output turned into files, prompt injection).
- Before deploying: `diff -rq` installed vs repo, and check that the "Canto" session is idle. Then `scripts\install-windows.ps1`.
- Live tests use throwaway chats only. Delete only those chats, by id.

## Risks
| Risk | Guard |
|---|---|
| Free models write junk memories | Budgets are small; secret and injection scan; journey plus undo; "ask before saving" switch |
| A bad skill quietly changes every chat | Skills always need approval; the curator archives (never deletes) only its own skills |
| Prompt cache broken → higher cost | Memory is frozen per chat (as in Hermes); test that the system prompt is identical across turns |
| Memory poisoned by a web page the model read | Load-time scan replaces bad entries with `[blocked]` in the prompt (as in Hermes), and the user can delete them from the journey |
| Background work eats free quotas | One review per trigger, max input 85%, skipped when all free models are resting |

## Open questions for later (not blocking phase 1)
- Should `USER.md` also be offered to Claude Code (for example, linked from `~/.claude/CLAUDE.md`)? It would mean one profile for both apps, but Claude Code would then read model-written text.
- LLM skill merging in the curator (Hermes keeps it off): revisit after a month of data.
