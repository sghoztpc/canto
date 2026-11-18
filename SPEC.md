# Reverse-engineering notes

The rebuild was called Tidepool until 2026-11-04, when it was renamed Canto.

**Source:** TikTok video 7701932706946403604 by @aiagentnewmodel, 22.68 s, 1920×1080. Caption: "Giao diện haness hút mắt với Calude" (an eye-catching harness UI with Claude).

**Method and its limit:** frames were read from the video at 0, 0.5, 3, 5.5, 8, 10.5, 13, 15.5, 18, 20.5 and 22.4 s, plus 3× zooms. The recording is the only source. No binary, bundle, network traffic or source code of the app was examined, so everything about its internals is inference. The caption and metadata do not name the app. The comments were not read.

## Observed

| Time | What the frame shows |
|---|---|
| 0 s | Dark UI, `/theme` being typed. A user bubble says "make my chat feel alive". "Thinking…" shows beside a pixel creature that sits above the composer |
| 0.5 s | Picker above the composer: `/theme`, "ASCII wallpapers", "↵ apply · esc close", with 8 live thumbnails: Claude Code ✓, Cloud Drift, Honu Lagoon, Koi Pond, Jellyfish, Paper Boats, Fireflies, Moonlit |
| 3–8 s | A click changes the wallpaper immediately and moves the ✓. The picker stays open. Reply: "On it ✻ eight live ASCII wallpapers, painted in characters and always moving." |
| 10.5 s | Picker closes, chat continues on the chosen wallpaper |
| 13 s | Later in the chat, the title is now "Honu Lagoon chat theme". Reply: "I can remake Honu Lagoon in any of these: the renderer already computes a colour per cell, so only the mark changes." |
| 13–18 s | After "make my chat Honu Lagoon", the reply contains a card with a live thumbnail, "Chat theme · ASCII lagoon · 60 fps", "✓ Applied" and "Preview". Text follows the card: "text sits on frosted glass so it stays easy to read" |
| 15.5–22 s | "ok, I'm never switching back" is typed into the composer and sent. The reply appears gradually: "Same. The la" at 18 s, "Same. The lagoon agrees" by 20.5 s |

Visual details:
- Each sprite is a set of nearly square grid cells, about 1.2% of the window wide. Each cell is a tinted tile with a dark glyph: `S t % $ X` on saturated sprites, `; : t %` on pale ones. Colour varies per cell.
- Wallpapers, read from frames at 0.25, 1, 2.25, 4, 5, 6.5, 8 and 11 s:
  - sun with uneven rays
  - flat-bottomed clouds and small `^ v` birds
  - lagoon with gold fish in diagonal strings, pink reef fish and turtles
  - koi pond with long white, red and black koi, lily pads, single-tile petals and dotted ripple rings
  - jellyfish with domes and broken strands
  - tilted white lozenges for the paper boats, seen from above, with small orange tiles
  - fireflies with halos and clumps of green characters along the bottom
  - thin crescent moon with long flat cloud bands
- Backdrop has a gradient, bright vertical bands beside the reading column and at the right edge, faint grid patches, dot patches and stray characters.
- From the picker, sprites stay sharp behind the reading column, and panels are tinted to suit the wallpaper: dark teal on the lagoon, navy on jellyfish, pale only on Cloud Drift.
- After the model applies Honu Lagoon (13 s onwards), panels become pale frosted glass and sprites blur behind the column.
- **Deliberate difference from the video:** by default Canto covers and softens the sprites behind messages, because sharp sprites made text unreadable (contrast as low as 1:1). Settings, Appearance, "Behind the text", See-through restores the video's look. An empty chat always shows the full wallpaper, with the welcome text on its own small panel. Panel tints on Honu, Koi and Boats are also darker than the video's.

Transitions:
- **Theme switch** (0.8, 2.1, 4.5, 4.6 and 7 s): a circle grows from the clicked thumbnail, slowly and then fast, over a few tenths of a second. It covers the whole window. Inside it the sidebar, title bar, picker and text are already in the new theme. Its edge is several rows of scattered small characters.
- **Picker** (9.5 s): as it closes, the chat slides down to the composer. The chat is anchored to the composer, not the top of the window.
- **Replies** (1 to 2.5 s, 18 to 20.5 s): text appears a few characters at a time.
- **Creature** (0.25 vs 0.8 s): walks left while the model is thinking and returns right, standing on top of the picker or composer.
- The 10.5 to 13 s jump to a different chat is an edit in the video, so no transition can be read from it.
- UI: sidebar with Pinned and Studio groups, title bar with the chat title, composer with `+`, "Type / for commands" and a mic. The creature changes position between frames.

## Inferred

- Canvas (or similar) renders the wallpaper behind a translucent UI, and `backdrop-filter` causes the blur. The app's own text says a colour is computed per cell, and that supports the per-cell model.
- The theme switch looks like a browser view transition with a growing `clip-path` circle, which Canto uses. The original's method cannot be seen. The reveal's exact timing is estimated from frames 0.1 s apart.
- Themes are per chat, because the app says "a theme for this chat".
- The model triggers the theme change and the card through some tool or structured output. The mechanism cannot be seen. Canto uses text markers.
- It may be a real product, a prototype or a scripted demo. The recording cannot distinguish these. Replies could be canned, so nothing here shows which model was used.

## What the rebuild does differently

| Original | Canto | Why |
|---|---|---|
| One unnamed model | Gemini and Claude, switchable mid-chat, each reply labelled | Requested |
| "Claude Code" theme and pixel creature | "Ember" theme and an original octopus, Pip. All sprites redrawn procedurally | Not reusing the original's branding or art |
| macOS window controls, Studio group, mic, other title-bar icons | Left out | They would do nothing here, or are out of scope |
| "60 fps" | Wallpaper runs at 30 fps, thumbnails at 14 | Stepped grid motion does not gain from more; saves battery |
| Eight wallpapers | Also Cappuccino and the four Catppuccin flavours | Added at the user's request; not in the video |
| Plain composer | Model, Effort and Fast mode menu, a + menu, and a settings window | Added at the user's request, modelled on screenshots of the Claude app's menus |
| Sidebar of saved items, no message actions | New, Search, Projects, Artifacts, Scheduled, Customize, and Copy, Retry and Branch on messages | Added at the user's request, modelled on screenshots of the Claude app |
| No tutor | Study mode with memory across chats | Added at the user's request; inspired by ChatGPT's study mode, written independently |
| Picker opens only from `/theme` | Also a **Theme** button beside the message box | Typing a command is hard to discover |
| No tool use visible in the video | File and command tools with per-chat folders and approvals | Added at the user's request; this part is original, not reverse-engineered |

## Verified on the rebuild

Tested on 2026-11-04 in the app's browser pane, against live models.

- Gemini (`gemini-flash-lite-latest`) streams, and a named request applies the theme and shows the card.
- Claude (`claude-haiku-5-5`, `claude-opus-5-5`) streams and keeps context from a Gemini turn in the same chat.
- A vague request opens the picker. Esc restores the previous wallpaper. Theme, chat and model survive a reload.
- A 503 from Gemini shows an error card with a working Retry.
- Stop keeps the partial reply and leaves no Claude process or temp folder.
- HTML in a reply stays inert. Other origins, other hosts and path traversal are refused. The server listens on 127.0.0.1 only.
- At 375 px wide there is no horizontal overflow.
- Slowest wallpaper's draw call at 1600×900: about 6 ms of JavaScript, against a 33 ms budget.

Agent tools, tested on a small project with a real bug and a fake `.env`:

- Gemini (`gemini-flash-lite-latest`) found the bug, proposed the fix, and ran the tests after approval. A separate test run outside the app passed afterwards.
- Claude (`claude-haiku-5-5`) continued the same chat after Gemini's turn, and it followed the same approval gates.
- The file stayed unchanged while an edit was waiting, and after a Deny. After the Deny, Claude stopped and asked.
- Reading `.env` waited for approval. Stop cancelled it, and the fake secret never reached the chat log.
- "Allow edits for this chat" let the next edit through without asking, and the title bar showed it was on.
- `npm test` covers folder confinement for every file tool, including links, plus secret scrubbing, command timeout and stop, and quoting.

Visuals, compared with the video's frames:

- All eight wallpapers and all eight live thumbnails were captured at full size.
- A reveal was paused partway and matched the video's look: a circle from the clicked thumbnail, with panels and text in the new theme inside it.
- A model request and the card's Apply button both produce the frosted state.

Model menu and settings, with real clicks and key presses unless noted:

- The menu, Effort flyout, number shortcuts, Esc and focus return work. High and Low were saved and reached live replies on Claude Haiku and Opus. Max on Gemini showed as High.
- Fast mode on Opus 5.5 reported "did not apply" on the account tested. A reply actually running fast has not been seen.
- Settings: Show Pip and Ctrl+Enter were checked with real input; text size and Wallpaper motion through scripted changes.

+ menu, Study mode and connectors, tested live:

- The + menu, Slash commands, Add folder and the Connectors and Plugins flyouts work with real clicks.
- An image, a text file and a PDF reached Gemini and, in a separate chat, Claude Haiku. Each read them correctly. Fake and unsupported files were refused. Files were added by a drop event, not through the Windows file dialog.
- A local test MCP server connected through the Settings form, its tool call waited for approval and returned its result, and it reconnected after a restart.
- A `/learn` session on Claude Haiku checked the learner's level, recorded progress and raised mastery after a correct answer. A new chat on Gemini then knew what had been learned.
- `/explain` expanded its saved prompt and got a reply.

Message buttons and sidebar views, tested live:

- Copy, Retry and Branch work with real clicks. Retry on an earlier reply warned first, changed nothing when declined, and removed later messages when accepted. A branch kept its own history and left the original intact.
- Ctrl+K search found matches and opened the right message.
- A project's instructions changed a reply ("AHOY. Blue.").
- Personal instructions changed a reply.
- A task fired by itself from the timer at 16:20:14, ran with no folder or tools, and rescheduled for the next day. Run now, the badge and opening a run also worked.
- An artifact's own scripts and styles ran in the viewer. Its fetches to this app and the internet, reading the parent page, cookies, storage and image loads were all blocked, checked from inside the frame.
- Text contrast was calculated from real wallpaper pixels with the app's blur, filter and tints applied: 13 themes, normal and frosted, at 6 moments in the animation, at 1024×768, over the reading column, sidebar, title bar and welcome panel. On Clear, main text was at least 5.68:1 and secondary text at least 4.53:1. On Balanced, main text was at least 4.83:1, and secondary text fell to 3.81:1 on Latte and 4.05:1 on Frappé. See-through was measured before the other panel changes, with main text as low as 1:1, and is kept as an opt-in for the video's look.
- "Behind the text" was changed in the Settings window, took effect at once and survived a reload. Invalid values were refused.
- Revert on a copy of a real chat: cancelling changed nothing, confirming removed that message and everything after it, saved the change and restored the text to the composer. Sending it again got a fresh reply from Gemini. Reverting the first message left an empty chat. The server refused a reply's id, an unknown id, and any revert while a reply was generating. The dialog was answered by a test stub, so the native dialog itself was not seen.
- Gemini list on a free-tier key: of 16 listed chat models, 5 were hidden (`gemini-2.5-pro` and `gemini-2.5-flash-lite` returned 404; `gemini-pro-latest`, `gemini-3.1-pro-preview` and `gemini-4-argon` returned 429 with `limit: 0`). The app's own check matched a separate manual one. 6 models answered, and 5 were kept after a 503 or a timeout, so those are reachable but were not seen to reply.
- Sidebar buttons were clicked at 640 px and exercised at 1024 px: each was reachable while its counterpart was hidden, and focus moved between them.
- Usage: the Claude CLI's `rate_limit_event` gave 24% session and 69% weekly, shown with reset times after pressing Refresh. A real Gemini reply raised that model's count by 1 request and 709 tokens. Gemini's API returned no quota headers or remaining-quota fields, so its figures are local counts.
- The model menu: real mouse hovering opened Alhena and Castor versions and switched between them. Picking a version changed the chat's model. Esc closed a panel with the mouse resting on its row. The arrow keys moved in and out of a panel. The versions panel stayed on screen at 640 px.
- Thinking, on one test each: Gemini 3.5 Flash and Claude Haiku and Sonnet sent summaries ahead of the reply, and Gemini 3.5 Flash Lite reported only a token count on a short puzzle, but sent a summary on a longer request, so sharing varies by reply. A typed follow-up on Haiku streamed its thinking open, then folded to "Thought for 4 s". Opus and Sonnet skipped thinking on an easy puzzle, and Opus was not tried on a harder one.
- Theme in the sidebar opened the picker, and Esc closed it. The usage chip updated by itself after a reply, opened the Usage page, and fit the title bar at 640 px.
- Numbered lists: a real Gemini reply with blank lines between steps showed 1, 2, 3, 4, with its bullets and closing sentence after them. Nested lists and other shapes are unit-tested in `test/markdown.test.js`.
- Strands: `/strands-scaffold` in a real chat called `strands-docs → search_docs` twice after approval, each returning strandsagents.com pages, and a denied third call ended in a working `@tool` example.
- Claude Code skills: 311 found in 10 groups on this PC, 17 of them prefixed for clashing names, adding 111 KB to `/api/state`. A real `/crafting-effective-readmes` request opened two of the skill's own files with `read_skill_file`, without approval, and saved its README as an artifact. The message and chat title showed the typed command, not the expanded prompt.
- Claude Code connectors: 9 servers imported, 8 connected (281 tools). jupyter timed out, as it does in Claude Code, and was added switched off. Sending every tool's description would have added about 177k characters to each message; names only adds 6k. In a real chat the model called `connector_tools` without approval, then `gemini · ping` after approval, and reported its result.
- Folders: 6 copied from Claude Code (the user folder, Obsidian, D:\Documents, both uma_bot folders and System32); 2 trusted folders no longer existed and were skipped. In a chat with no connected folder, the model listed D:\Documents without asking. The slash menu showed all 324 commands in a scrolling list, and the arrow keys kept the selected one in view.
- Permission modes, in one real chat with Gemini: Shift+Tab cycled Ask, Accept edits, Plan and back, and each change was saved. In Plan mode the model only listed the folder, then wrote a plan, and Approve this plan? appeared. Yes, accept edits switched the mode and created hello.txt without an approval card. Declining the Bypass warning kept the old mode. In Bypass, Get-Date ran without asking.
- Folder sessions, by clicking: New in a chat with no folder made one with no folder. Working in, set to D:\Documents, saved the folder and moved the chat into a Documents group above No folder. That group's + started a chat in D:\Documents, and New from there stayed in it.
- Changes and Terminal, in one real chat with Claude Haiku in Accept edits: an edit and a new file ran without asking, and Changes showed "2 files changed +5 −1", with `line two` → `line 2 (edited)` and todo.md as new. The model's command waited for approval, then showed in Terminal with its output. A command typed in the panel ran in the chat's folder, was saved, and was still there after a restart. Ctrl+` opened the terminal. This also found that PowerShell's progress bars were leaking `#< CLIXML` blocks into every command's output; they are now off, with a test.
- CLAUDE.md, in one real chat with Claude Haiku: the test folder held a CLAUDE.md that said to end with PINEAPPLE and imported docs/extra.md, which said to start with MANGO. The reply was "MANGO Hi there, good to see you!" with PINEAPPLE on the line after, so both files reached the model. /memory showed the two files, the import marked as Imported, and a button to create the user file. The setting turned it off and on, and asking Open for C:\Windows\win.ini was refused.
- Token saving and skills on their own, in one real task on 2026-11-11 with Opus 5.5 at High, in the vault's Năm 3 folder (97 notes, 5 subjects): "create a blueprint and a game plan for my end-term exams".
  - The model searched the skills itself, loaded study-plan, asked for study hours, weak spots and countdown length, then wrote Exam Blueprint.md and Exam Game Plan.md. It checked that only those two notes had changed.
  - The second turn made 10 model calls: 186,730 input tokens read from the cache, 39,393 written, 20 uncached. That is 83% from the cache.
  - The instructions sent with each message went from 16,466 characters to 8,499. Connectors went from 6,110 to 1,231 with all 283 tools connected, and Ponytail's 3,088 were dropped for a folder of notes.
  - The chat so far was sent as 67,507 characters instead of 83,149.
  - It also found that OmniRoute never started from Canto, because Node escaped the quotes in the command. Fixed, and it now starts in the background (18 s here).

Not verified:
- Token saving on Gemini and OmniRoute. They get the shorter old results, but report no usage to compare.
- Whether a model misses detail that the shorter old results left out. Not seen in the test.
- Open in Notepad, and creating a CLAUDE.md from the Memory tab. Not clicked, so nothing opened on the desktop.
- /init writing a real CLAUDE.md.
- A file over 200 KB or a binary file in Changes. Only unit-tested.
- A command typed in the panel that runs long or is closed mid-run.
- The panel on a window under 800 px, where it covers the chat.
- A folder that has been deleted or renamed since a chat used it. A new chat then falls back to no folder, by code only.
- Starting a project chat, whose project folder should win over the current one.
- A model trying to edit in Plan mode. In the test it never tried, so the refusal only has a unit test.
- Ask mode in a live chat since the change. It is the old behaviour and has unit tests.
- An edit or command outside a chat's connected folder, through the approval card.
- A real call to any imported connector other than gemini's ping. Each was only started and listed its tools.
- A connector with more than 150 tools. rea lists at least 150, so some of its tools may be cut off.
- Turning a skill group off or on from Settings, or Import again, in the UI. Both endpoints only have the server code path, not a click.
- The other 309 skills one by one. Many were written around Claude Code's tools.
- A fenced code block inside a list item, which still shows its ``` marks as text.
- Thinking through a tool step, or Stop while thinking.
- Falling back if the CLI refuses `--thinking-display`. Only the check for that error is unit-tested.
- Opening Theme from the sidebar on a window under 800 px, which should also close the sidebar.
- Usage figures against the ones Claude Desktop shows. They come from the same account, but were not compared side by side.
- A Claude reply in a normal chat updating the figures. Refresh uses the same code path.
- A Gemini daily limit bar or "you hit a limit" note, which need a real 429 from a quota with a stated limit. Only unit-tested.
- How often the ⚠ marks are right. Each comes from one try and differed between two checks minutes apart.
- The new menu inside Brave. Clicks and hovers were tested in the preview pane, against the installed server.
- The daily background re-check of Gemini models. Only the first check has run.
- A chat or scheduled task saved with a Gemini model that later got hidden.
- Revert's warnings for attached files and for tools that changed something. Those two messages have not appeared in a live run.
- Contrast for text on its own surfaces (code blocks, tool cards, user bubbles, menus), or at other window sizes. These were only checked by eye, if at all.
- A task catching up after Canto was closed. Only `isDue` is unit-tested.
- A scheduled run where the model tries to use a tool. The test model did not try, so that branch has not run live.
- Retry after a real file edit, and Branch on a chat with attachments, in a live run.
- Download in the artifact viewer, and a markdown artifact.
- Copy's clipboard API in an ordinary browser. The fallback worked in the app's embedded browser.
- The Windows file dialog, Ctrl+U, paste, and a real drag from Explorer.
- A real third-party MCP server. Only the test server has been run.
- Review timing over real days, and a wrong answer in a live session. Both are covered by unit tests only.
- Clicking Export, because that downloads a file. The data route behind it was checked, not the saved file.
- The Default wallpaper, Type replies out and Theme switch animation settings, in a live run.
- The menu and settings window at phone width.
- How the transitions look in motion. The pane was hidden during testing, so these were checked only as still frames. Smoothness and the 420 ms reveal length have not been judged by eye.
- The reveal's character ring in a clean frame. It appeared in one captured frame, but pausing a reveal clears it.
- Real on-screen frame rate. The pane was hidden during testing, which throttles animation, and the timing above excludes GPU work.
- `claude-sonnet-5-5`, `claude-fable-5-1`, and most of the Gemini models in the menu. The agent loop was run only on `gemini-flash-lite-latest` and `claude-haiku-5-5`.
- A live prompt-injection attempt from a file. Injected instructions were not tried against the models, and the approval gate is what limits the damage.
- Long multi-file tasks. The test project was four files, and tasks ran for under ten tool steps.
- Sensitive-file and command approvals when "Allow edits" is on, in a live run. `alwaysAsk` is unit-tested, and the server's check is one condition.
- The tool loop on macOS or Linux. `run_command` has a POSIX path that was never run.
