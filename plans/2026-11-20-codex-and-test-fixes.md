# Plan: Codex as its own provider, compact usage, and the 4 fixes from the final test (2026-11-20)

Same rules as plans/2026-11-19-results-workflow.md (no vault writes, node for data JSON, tests + deploy + commit per
phase, stop and report if the code doesn't match). Leave lib/omniroute.js's uncommitted Codex lines as the starting
point: they were added by the user's other session; this plan commits them as part of Phase A.

Facts (read from OmniRoute's /v1/models on 2026-11-20):
- Codex models come through OmniRoute as `codex/<id>`. Families: Astra, Sol, Terra, Luna (+ `gpt-reserve`, hidden,
  and `codex-auto-review`). Image models (`*-image`, `gpt-image-*`) are not chat models.
- Effort variants exist for EVERY chat model under the `cx/` prefix (72 ids): each of codex-auto-review, gpt-6.2-astra,
  gpt-6-astra, gpt-6.2-sol, gpt-6.1-sol, gpt-6-sol, gpt-5.6-sol, gpt-6.1-terra, gpt-5.6-terra, gpt-6-luna,
  gpt-5.6-luna and gpt-reserve has `-low/-medium/-high/-xhigh/-max`. The older `codex/` alias lists only some of
  them, so Canto must use the `cx/` ids. (Corrected 2026-11-20 after the user's OmniRoute screenshots.)
- Price per million tokens (in/out), a guide to class: 6-astra 10/50, 5.6-sol 5/30, 5.6-terra 2.5/15, 6-sol 2/10,
  6.1-sol 2/10, 5.6-luna 1/6, 6-luna 0.1/0.5. 6.2-* have no price listed.

## Phase A — Codex as its own provider (about 2 h)
A1 A `codex` provider in Canto (id `codex`), backed by OmniRoute's API, listed in the model menu as its own row
   "Codex" (not under OmniRoute). Its menu shows one entry per family, newest version: Astra (gpt-6.2-astra),
   Sol (gpt-6.2-sol), Terra (gpt-6.1-terra), Luna (gpt-6-luna); older versions under "More". `codex/` models are
   removed from the OmniRoute row so nothing shows twice. Image models and gpt-reserve are not listed.
A2 Effort picks the model, for Codex only: effort low/medium/high/xhigh/max sends `<model>-<effort>` when that
   variant exists, else the base model. No effort parameter is sent to Codex. The menu's Effort control works the
   same as for other providers; the chosen effort is visible in the reply's route line ("gpt-6.2-astra-max").
A3 Ranking (the 7-step ladder): Astra = heavy, Sol = standard (high), Terra = standard, Luna = light.
   Add them to the team lists after the current entries of the same class: heavy += codex:gpt-6.2-astra;
   standard += codex:gpt-6.2-sol, codex:gpt-6.1-terra; light += codex:gpt-6-luna. Auto's effort for that step
   chooses the variant (A2).
A4 Cooldowns and usage limits apply per Codex model as for other providers.
Tests: menu grouping, effort→variant mapping (with and without variants), ranking lists, no duplicates.
Commit: "Codex as its own provider; effort picks the model".

## Phase B — Compact usage panel (about 45 min)
B1 "Other models" rows: one line each (name · tag · the most important limit), details on hover/expand.
B2 OmniRoute account rows are named by the service, not the account: the Codex plan's row reads "Codex", and no
   email address is shown anywhere in the panel.
Tests for the row names (no "@" in any row name). Commit: "Compact usage panel; Codex row".

## Phase C — The 4 fixes from the final test (about 2 h)
C1 Reviewers: roles.reviewer = [codex:gpt-6.2-astra (effort xhigh), claude:claude-opus-5-5]. A review uses the
   first that can run. When none can run, Canto retries the review by itself every 15 minutes (shown on the strip:
   "Review waiting for a model, next try 02:15"), and also when any message arrives.
C2 Writers: roles.writer = [api-deepseek:deepseek-v4-pro, codex:gpt-6.2-sol (effort high), claude:claude-opus-5-5].
   When none can run, the job waits and retries every 15 minutes instead of stopping.
C3 Every subject is reviewed: the outputs reviewed = the declared outputs PLUS every direct subfolder of the job's
   main output folder that holds .md files. The planning prompt asks for one output per subject.
C4 No link skipped silently: at the start of planning, Canto puts every URL in the request into `## Sources` as
   `unvisited`. Before the first work round, Canto itself probes each unvisited URL once with the saved-profile
   browser and classifies it (so a sign-in link becomes `needs-login` and reaches the blocker card). C13 fails while
   any source is still `unvisited`, and ticking a checklist item that names a source does not change its state.
Tests for each rule. Commit: "Final-test fixes: reviewer and writer fallback, all outputs reviewed, links probed".

## Phase D — Test again (mostly waiting)
D1 Same 4 links into `Documents\Canto-test\Final2`, full workflow, Codex and Opus both in the reviewer list.
D2 The user signs in to SharePoint when the card asks.
D3 Pass: all 4 subjects reviewed; SharePoint reached the card; job ends done (or stopped with an honest scorecard);
   each course scores at least 90% of the real vault course on the standard; no vault file changed.
