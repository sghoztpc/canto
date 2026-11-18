# Canto

A local agent harness with live ASCII wallpapers, connected to Gemini and Claude. Connect a folder and either model can read it, edit it and run commands in it, with your approval. Rebuilt from a 22-second screen recording; see [SPEC.md](SPEC.md) for what was observed and what was inferred.

## Run

Needs Node 22 or newer. There is nothing to install.

```bash
npm start
```

Then open http://localhost:4517.

## Install on Windows, as its own app

```bash
powershell -NoProfile -ExecutionPolicy Bypass -File native/build.ps1
```

```bash
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/install-windows.ps1
```

The first command builds `Canto.exe`, a small Windows app that shows Canto in Edge WebView2, so no browser is needed. It uses the C# compiler that comes with Windows and the three WebView2 files in `native/lib`, from Microsoft's NuGet package Microsoft.Web.WebView2 1.0.4314.35. The WebView2 runtime is already part of Windows 11.

The second command copies Canto to `%LOCALAPPDATA%\Programs\Canto` and adds **Canto** to the Start menu. Close Canto before you run it, since an open `Canto.exe` cannot be replaced. Your chats and settings live in `data` inside that folder, and running the script again leaves `data` alone.

What `Canto.exe` does:
- It starts the local server if it isn't running.
- It keeps one window: opening Canto again brings that window forward.
- It remembers the window's size and place, in `data\window.txt`.
- It opens links to other sites in your default browser.
- Its browser storage is in `data\webview`, separate from any browser's.

`launch.ps1` still opens Canto in a Brave app window instead, if you prefer that.

Canto is built to work in a tiling window manager such as komorebi, where a tile can be small. The window has no minimum size, so komorebi decides its size. As the tile gets smaller:
- Below 800 px wide, the sidebar becomes an overlay and closes whenever the window gets that narrow.
- Below 560 px, the title bar shows only the session figure and a shorter folder name.
- Below 420 px, the usage chip goes. Settings, Usage still has it.
- On a short window, the model, permission and + menus scroll instead of running off the top.

The title bar's buttons, the composer and every menu stay reachable down to 300 × 394.

The server keeps running after you close the window, so scheduled tasks can still fire and it reopens instantly. It stops when you sign out or end the `node` process. To uninstall, end that process, then delete the folder and the Start menu shortcut. Deleting the folder also deletes your chats.

The app also has a web manifest, so Brave can list it under brave://apps: open http://localhost:4517 in a normal tab and choose the install icon in the address bar. An app installed that way does not start the server by itself, so keep using the Start menu shortcut unless the server is already running.

## Connecting the models

| Provider | How it connects | What it needs |
|---|---|---|
| Gemini | REST API, streaming | `GEMINI_API_KEY` in the environment |
| Claude | The `claude` CLI, streaming | Claude Code installed and signed in. No API key |

Claude replies count against your Claude plan's usage. Gemini replies count against your API key's quota. Pick the model in the menu at the top right; each reply is labelled with the model that wrote it, and you can switch mid-chat.

The default Gemini model is `gemini-flash-lite-latest`, because it was the most reliable under load when this was built. The other models come from Google's live list, minus any your key can't use. Google's list includes models a key may never call, so Canto sends each one a one-token request, first on the first run and then once a day, and hides those that refuse (a zero quota, or retired). The result is saved in `data/gemini-models.json`; delete that file and restart to check again now. A model that is busy or slow stays listed with a ⚠ beside it, so you may still see "high demand" errors. If that happens, press Retry or choose another model. The ⚠ shows how that version behaved the last time it was tried, by the daily check or a real reply, so it can change from one try to the next.

### Thinking

When a model shares its thinking, it streams in above the reply, then folds away to "Thought for 8 s" when the answer starts. Click to open it, or turn on Settings, General, Keep thinking open. It is saved with the chat, but never sent back to the model.

What you see is a summary the provider writes of the model's reasoning, not its raw thoughts, and not every reply has one:

- **Gemini** shares summaries on some replies and not others. Flash versions usually do, and Flash Lite versions often don't. When a reply used thinking but shared none, its label says how many tokens it used.
- **Claude** decides for itself whether a question needs thinking, so an easy one may show none. Canto asks for summaries with `--thinking-display summarized`, which isn't in the CLI's `--help`. If a future CLI refuses it, Canto carries on without thinking.

### Usage limits

The top bar always shows what you have used. Hover over it for reset times, or click it to open Settings, Usage.

- **Claude** shows the real share used of your plan's session and weekly limits, with reset times. These are for your whole account, so they include Claude Desktop and Claude Code. The Claude CLI reports them with each reply, so they update when you get a reply here. Refresh sends one very short Haiku message to get current figures, which uses a tiny part of your limit.
- **Gemini** shows requests and tokens sent today by model. Google doesn't report how much quota is left, so this is a count of what Canto sent, not a share of your limit, and it can't see use of the same key elsewhere. If Google states a model's daily limit in an error, that model gets a bar too. Counts reset at midnight Pacific time, when Google's daily quotas do.

## Using it

- Press Enter to send and Shift+Enter for a new line.
- Type `/` to see the commands: `/theme`, `/workspace`, `/model`, `/learn`, `/settings`, `/new`, and any plugins.
- The **+** beside the message box adds files or photos (or press Ctrl+U, paste, or drag them in), connects a folder, and opens Slash commands, Connectors, Plugins and Study mode.
- Click the model name beside the send button to choose a model, Effort or Fast mode, or to see usage. Hover over Alhena or Castor to choose a version. With the menu open, the number keys pick a Claude model.
- **Settings** is at the bottom of the sidebar, or press Ctrl+,.
- Click **Theme** in the sidebar, or type `/theme`, to open the wallpaper picker. The arrow keys or a click change the wallpaper. Enter keeps it and Esc goes back.
- `/theme koi` applies a wallpaper by name, and so does asking the model: "make my chat Honu Lagoon".
- Each chat keeps its own wallpaper. Chats are saved in `data/chats.json`.

**Effort and Fast mode.** Effort goes to Claude as `--effort`, and to Gemini 3 and later as a thinking level, where Extra and Max work like High. Fast mode is Opus 5.5 only and depends on your plan: the CLI can accept it and still run at standard speed, so each reply reports it if that happens. Ultracode from the Claude app is left out because the CLI has no such option.

**Message buttons.** Hover over a message for its time, **Copy**, **Retry** and **Branch**. Retry generates a reply again; if that would remove later messages, it asks first, and it says if file edits or commands were already run, because those are not undone. Branch starts a new chat with a copy of everything up to that message.

**Search** (Ctrl+K) looks through the titles and messages of every chat.

**Projects** group chats under shared instructions and an optional folder. New chats in a project start with that folder connected.

**Artifacts** are pages and documents a model makes for you to keep. Pages run in a sandbox with their own scripts and styles, but no access to your chats, this app, cookies, storage or the network, so a page that needs the internet won't work. Downloaded pages are not sandboxed once you open them yourself.

**Scheduled** tasks send a prompt to a model on a schedule, and each run makes a new chat listed under that task. They run only while Canto is open; a task that came due while it was closed runs once at the next start. They use your model limits. Nobody is there to approve anything, so they have no tools, folder or connectors.

**Customize** holds your personal instructions, which go to the model in every chat.

**Gemini names.** Gemini models show under the names of stars in the Gemini constellation: Pollux (Pro), Castor (Flash), Alhena (Flash Lite) and Wasat (Argon), each grouped with its versions. Hover over a version to see its real id, which is what requests use.

**Files.** Images (10 MB), PDFs (20 MB) and text or code files (1 MB) go to both providers. Attachments are stored in `data/uploads` and deleted with their chat. Every file in a chat is sent again on each step, so large files use more of your quota.

**Study mode.** Turn it on from the + menu, or type `/learn` and a topic. The model becomes a tutor that guides you with questions, teaches one idea at a time, and always ends with something for you to do. It records what you learn in `data/learner.json`, so any chat on any model can pick up where you left off, and it brings concepts back for review (right away if you got one wrong, up to 30 days later if it's solid). This record is sent to the model only while Study mode is on. See or delete it in Settings, under Learning. Models judge your answers themselves, so treat the mastery levels as a rough guide.

**Connectors** are local MCP servers, started with a command you enter in Settings. Their tools join the model's, and every call asks you first. A connector runs with your permissions, so only add servers you trust. It does not receive this app's secret environment variables; give it what it needs in its own settings. These are stored unencrypted in `data/connectors.json`. Remote and OAuth connectors are not supported, and neither are MCP resources or prompts.

**Plugins** are saved prompts that become slash commands. `{{input}}` is replaced by whatever you type after the command. They add no code to the app. Your message shows the command you typed, while the model gets the full prompt.

**Skills from Claude Code.** Every skill and slash command installed for Claude Code is also a slash command here: your own skills (`~/.claude/skills`), your commands (`~/.claude/commands`), the Claude app's built-in skills, and the plugins Claude Code and the Claude app have turned on. Canto keeps only a list of them, looks again each time it starts, and reads a skill from where Claude Code keeps it when you use it, so updates there show up here. When a skill points to its own files, such as templates, the model can open them with a `read_skill_file` tool. That needs no approval, and it can't read anything outside that skill's folder. Settings, Plugins, From Claude Code turns whole groups on or off and looks again. When two skills share a name, the later one gets its group as a prefix, such as `/superpowers-brainstorming`. Skills written around Claude Code's own tools, such as browsing or running scripts, only partly work here, and the model is told to say so. Claude Code's hooks and agents are not imported.

**Folder sessions**, as in Claude Code. A new chat starts in the folder of the chat you are in, or the last folder you used. An empty chat shows Working in, which picks from your recent and allowed folders, another folder, or none. The sidebar groups chats by folder, most recently used first, under Pinned. Hover over a folder's name for its full path, and use its + to start a chat there.

**The working-mode standard.** Claude Code's modes are a grid: three models times four efforts. Canto applies that grid to every provider. Each model is a **class**:

| Class | Claude | Gemini | DeepSeek | OmniRoute (by size in the name) |
|---|---|---|---|---|
| Light | Haiku | Flash Lite | – | small (under ~15B), nano, mini, lite |
| Standard | Sonnet | Flash | deepseek-flash | mid-size |
| Heavy | Opus | Pro | deepseek-v4-pro | large (over ~120B), ultra, pro |

Every reply runs at an **effort**, and it reaches each model in its own way:
- **Claude:** its built-in effort setting.
- **Gemini:** its thinking level.
- **DeepSeek and other API providers:** `reasoning_effort`. A live check showed DeepSeek accepts it, but it barely changed a small problem.
- **Every model except Claude** also gets short written working rules for the effort, from "answer directly and briefly" up to "verify each step".
- Above High, only Claude goes further.

**Auto: a model and an effort per message.** New chats start on Auto, which is also at the top of the model menu. Before each message runs, Canto grades it onto one of 7 steps:

| Step | Mode | For |
|---|---|---|
| 1 | Light · Low | small talk, a yes/no, one fact |
| 2 | Light · Medium | a short question, a definition |
| 3 | Standard · Low | a small, clear task |
| 4 | Standard · Medium | everyday coding, writing, explaining |
| 5 | Standard · High | a detailed task across a few files |
| 6 | Heavy · Medium | design, or a hard bug with a clear scope |
| 7 | Heavy · High | planning, architecture, long reasoning |

- **The top:** Auto never goes past Opus High, and subagents are capped at High too.
- **Which model runs:** the step's class picks a list, tried in order. Light is Haiku → Gemini Flash Lite → OmniRoute. Standard is Sonnet → DeepSeek Flash → Gemini Flash. Heavy is Opus → DeepSeek v4 Pro → Sonnet. Whichever model runs takes the step's effort with it.
- **Grading:**
  - A free check on the words settles the clear cases.
  - An unclear message goes to the grader list. DeepSeek Flash answers in about a second for a fraction of a cent. Free Gemini Flash Lite comes second, since it often takes 7–8 seconds.
  - The grader sees only that one message.
- **Plan mode is always step 7.** Checking an approved plan is step 4.
- **When a Claude limit is high,** light and standard skip Claude. Heavy keeps Opus.
- **The reply label** says "Auto 4/7 · Deepseek Flash · Medium", and hovering shows who graded it and why.
- **Changing the lists:** Settings, Models, Auto-switch.

**Claude Code uses the same workflow.** It can't switch its model per message, so it gets the closest native setup:
- **Model:** `opusplan`, so Opus plans and Sonnet builds.
- **Hook:** a `UserPromptSubmit` hook (`~/.claude/hooks/auto-route.mjs`) grades each prompt with Canto's own router. It shows "Auto: step N/7", and tells the model how deep to go and which agent to use.
- **Agents:** the shared agent files follow the same standard. These are architect (Opus High), deep-reasoner (Opus High), fast-worker (Sonnet Medium, which builds approved plans), qa-reviewer (Sonnet High) and searcher (Haiku Low).

**Plan, approve, build.** In Plan mode, the plan ends with "Approve this plan?". The first choice, **Yes, a subagent builds it**, works like this:
- **The plan goes to fast-worker word for word.** It must do the numbered steps in order, change only what the plan names, and stop and report rather than improvise when a step can't be done as written.
- **It reports each step** as done or not done.
- **The main model then checks** the work against the plan itself, and says what it did not verify.
- **The other choices** let the main model build the plan itself, as before.

**The team.** As in Claude Code with subagents, each model has a job. Set it in Settings, Models, Team:
- **Main agent** (Opus 5.5): new chats start on it. It plans, answers, and hands work out.
- **Subagents** (Sonnet 5.5 → DeepSeek → Gemini): architect, deep-reasoner, fast-worker and qa-reviewer run on this list, whatever model their files name.
- **Searcher** (Haiku 5.5 → OmniRoute's free models): Canto's own read-only agent for finding and reading things cheaply. The main agent is told to send it first rather than read a lot itself. A `searcher.md` in `~/.claude/agents` replaces it.

How the lists work:
- **Fallback:** each list is tried from the top. A model that is not set up, or that fails before it has done anything, hands over to the next one. One that fails part-way stops, since it may already have changed files.
- **Reports:** every report says which model ran and what was passed over first, and `data\agent-runs.jsonl` logs the same.
- **Saving Claude for the main agent:** subagents skip Claude while a Claude limit is at or above 90%, so the main agent keeps its room. Change this under "Save Claude for the main agent".
- **"auto":** as a model, it means that provider's best one at the time.

**API providers.** Any service with an OpenAI-style API can be added in Settings, Models.
- **DeepSeek** is already there and only needs its key.
- **Others** use the same form with their address, such as OpenRouter, Groq, Mistral, or a model server on this PC.
- **Keys** stay in `data\api-providers.json` on this PC and are never sent back to the page.
- **Plain http** is allowed only for localhost.
- **Once added,** a provider's models appear in the model menu and the team lists.

**The window.** `Canto.exe` draws its own title bar, as Claude Code does. The top row holds icons for Memory, Terminal, Changes and the folder, a ⋯ menu with usage and settings, and the minimize, maximize and close buttons.
- **Komorebi still tiles it,** because the window keeps its normal frame styles underneath.
- **The window shows at once** and the server starts behind it. Waiting for the server first had left komorebi holding an empty tile.
- **It comes forward once when the page loads,** if Canto was only just opened.

**Saving tokens.** Canto is built to use as little of your usage limits as it can:
- **Cached history (Claude):** the chat is sent as one block per message, and a block never changes once written. Claude's prompt cache then reuses everything up to the last call, so a tool step pays in full only for what is new. Sent as one piece of text, a 24,000-token chat was rewritten to the cache on every call; as blocks, the next call read 25,169 tokens from the cache and wrote 667.
- **Shorter old results:** long tool results from before your latest message are sent as their first and last lines. The model can run the tool again if it needs the rest. This only changes when you send a message, so the cache holds through a turn.
- **Smaller instructions:** with many connectors, a large connector shows only how many tools it has, and the model looks the names up. Ponytail's rules go only to folders that hold code.
- **Working rules:** a few lines tell the model to answer first, read only what it needs, and check its result against the request.
- **/context** (in the Memory tab) shows the size of what the next message sends, and what Claude reported each reply used, with the share read from the cache.
- **Turning it off:** Settings, General, Save tokens switches off the shorter old results and the working rules.

**Skills on their own.** As in Claude Code, the model can use your skills without a slash command. Before a big task it searches them with `find_skill`, and loads one with `use_skill`. Only those two tools are described in the prompt, not the skills themselves, so 300 skills cost no more than 3. Settings, General, Skills on their own turns this off.

**Subagents.** Canto runs the agents of the Claude Code Smart Orchestrator Kit (v2.1.3), from the same files Claude Code reads: `~/.claude/agents/NAME.md`, or `.claude/agents/NAME.md` in the chat's folder, which wins. Only the kit's agents are loaded: `architect` (Opus, high effort, reads only), `deep-reasoner` (Opus, xhigh, reads only), `fast-worker` (Haiku, low, edits and commands) and `qa-reviewer` (Sonnet, high, commands but no edits). `fable-planner` is loaded too when its file exists; it was removed on 2026-11-11 because the Pro plan has no Fable.
- **How one runs:** the model calls `delegate` with an agent and a task, or you write `@agent-architect` in your message, which runs that agent first, for certain. The agent is its own short tool loop (up to 20 steps) on its own Claude model, with only the tools its file lists. Its edits and commands ask you as usual, and an agent set to plan mode cannot change anything. Agents cannot delegate further.
- **What comes back:** only the agent's report goes to the main model, so its file reading does not fill the chat's context. The report's first line names the model that really ran, and says so when it is not the family the agent is set to. Each tool card of an agent starts with its name.
- **Evidence:** every run adds one line to `data/agent-runs.jsonl`: agent, model set, model that ran, steps, tokens and time. No prompts or paths are stored there.
- **Cost:** an agent is extra model calls on your Claude limits, on any chat model, including Gemini chats. The list of agents adds about 400 tokens to each message in a chat with a folder.
- **Turning it off:** Settings, General, Subagents.

**OmniRoute** ([diegosouzapw/OmniRoute](https://github.com/diegosouzapw/OmniRoute)) is a third model provider, beside Claude and Gemini. OmniRoute is a local gateway (`npm install -g omniroute`) that serves many providers' models through one endpoint, with fallback between them.
- **Setup:** make a client API key in its dashboard (http://localhost:20128, API Keys) and paste it into Settings, Models. Canto keeps the key in `data\omniroute.json` and never sends it back to the page; `OMNIROUTE_API_KEY` works too.
- **Starting it:** Canto starts `omniroute serve --no-open --no-tray` itself when it isn't running. It runs hidden, with no console window, no browser tab and no tray icon. Open the dashboard yourself at http://localhost:20128 when you need it. Its models show in the menu about 20 seconds later.
- **Which models:** the model menu's OmniRoute panel lists only named free models (`:free`) and your own combos, so nothing is billed.
- **Left out:** plain `auto` (it can pick a paid model), OmniRoute's `auto/*` routes (they need keyless providers set up first), the ambiguous `openrouter/free`, and video models.
- **Failing models:** a model that fails for good (blocked, removed) is hidden for a day. Busy or rate-limited models stay listed.

**Ponytail** ([DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail), MIT) makes the model write the least code that fully works. Its Claude Code plugin runs through hooks, which Canto doesn't have, so Canto adds Ponytail's core rules to the system prompt instead.
- **When it applies:** in chats with a folder, by default. Settings, General can switch it to every chat, or off.
- **Tuned for learners:** Canto adds a few lines on top. The model still explains its code step by step, prefers Python's standard library, and gives commands that work in PowerShell 5.1.
- **Skills:** its six skills (`/ponytail`, `/ponytail-review`, `/ponytail-audit`, `/ponytail-debt`, `/ponytail-gain`, `/ponytail-help`) appear in the slash list under Ponytail.
- **Updates:** the installer keeps a git checkout in `addons\ponytail` and runs `git pull` there each time.

**CLAUDE.md files** are read as Claude Code reads them, so Canto and Claude Code follow the same instructions. They are read again for every message, so an edit applies straight away.
- **Which files:** your own `~/.claude/CLAUDE.md`, then `CLAUDE.md`, `.claude/CLAUDE.md` and `CLAUDE.local.md` in the chat's folder and every folder above it. The files nearer the folder come last and win.
- **Imports:** `@path` in a file pulls in another file, up to 5 deep.
- **Size limit:** each file is cut off at 25,000 characters, and all of them together at 60,000.
- **/memory** (or the Memory tab in the side panel) lists the files this chat reads and opens them in Notepad. It can also create your own CLAUDE.md, or one in the chat's folder.
- **/init** asks the model to look through the chat's folder and write a CLAUDE.md for it.
- **Turning it off:** Settings, General, Read CLAUDE.md files.

A CLAUDE.md in a folder you didn't write, such as a downloaded repository, is followed too. Check it before you work there.

**Changes and Terminal**, as in Claude Code, open from the title bar into a panel on the right. Ctrl+` toggles the terminal.
- **Changes** lists every file the model created or edited in the chat, with +/− line counts and a line-by-line diff from how each file first was to how it is now. Canto keeps each file's text just before and after every edit, up to 200 KB; larger or binary files are listed but not shown. Show in Changes on an edit's card jumps to that file. Chats from before this feature have no saved changes to show.
- **Terminal** shows every command the model ran, with its output, and has a prompt to run your own in the chat's folder (or the first allowed folder). Commands you type run without asking, since you wrote them, and are saved with the chat. Like the model's commands, they cannot take keyboard input while running, and they stop after 5 minutes.

**Permission modes**, as in Claude Code, set per chat with the pill beside the message box, or Shift+Tab to cycle the first three:

| Mode | Reads | Edits | Commands, connectors |
|---|---|---|---|
| Ask permissions (default) | go ahead | ask | ask |
| Accept edits | go ahead | go ahead | ask |
| Plan mode | go ahead | refused | commands refused, connectors ask |
| Bypass permissions | go ahead | go ahead | go ahead |

Files that look secret ask in every mode except Bypass. Plan mode ends a reply with Approve this plan?, which switches to Accept edits or Ask permissions and starts building. Bypass warns before it turns on. "Allow edits for this chat" on an approval card switches the chat to Accept edits. Settings, General sets the mode new chats start in.

**Folders.** Settings, Folders lists folders the model can work in from every chat, as Claude Code can in the folders you trust it with. Copy from Claude Code adds Claude Code's trusted folders, except its throwaway session folders. Reads need no approval, and what the model reads goes to the model's provider. Edits, commands and secret-looking files still ask, and the always-ask list includes `.claude.json`, Canto's `connectors.json`, browser password and cookie stores, and key folders such as `.ssh`. A folder connected to a chat with /workspace comes first, so relative paths and commands start there. Scheduled tasks get no folders.

**Connectors from Claude Code.** The MCP servers set up for Claude Code (`~/.claude.json`), the Claude app (`claude_desktop_config.json`) and claude-mem were added as connectors on 2026-11-09, with their commands and settings copied into `data/connectors.json`. That includes any keys or tokens in their settings, which stay on this computer. This was a one-time copy: a server added to Claude Code later has to be added here too. When the connectors' tool descriptions would add more than 8,000 characters to each message, Canto sends only the tool names, and the model looks up the ones it needs with `connector_tools`, which needs no approval. Calling a connector tool still asks you first. Each connector can have up to 150 tools.

**Strands Agents** ([harness-sdk](https://github.com/strands-agents/harness-sdk)) is installed from its Claude Code plugin as five commands: `/strands`, `/strands-scaffold`, `/strands-add-tool`, `/strands-add-mcp` and `/strands-langgraph`. Each includes the plugin's guidance and the guides it points to. Its `strands-docs` MCP server is a connector, installed in `connectors\strands-docs` in its own Python environment, pinned to version 0.3.0 as the plugin is, and it only reads pages on strandsagents.com.

**Catppuccin.** Latte, Frappé, Macchiato and Mocha use the official colours from [catppuccin/palette](https://github.com/catppuccin/palette) (MIT). The cat, drinks and scene are Canto's own.

**Message actions.** Under your messages: copy, and revert, which removes that message and everything after it and puts your words back in the composer to edit. Under replies: copy, retry and branch into a new chat. Revert always asks first, because removed messages can't be restored. Retry asks when later messages or file changes are involved. Neither undoes file edits or commands that already ran.

**Readable text.** Messages sit on a tinted, blurred column, so sprites never compete with the words, and the wallpaper stays sharp in the margins and on empty chats. To change how much shows through, use Settings, Appearance, "Behind the text": Clear (the default), Balanced or See-through. See-through matches the look of the original video, but sprites can make text hard to read.

**Transitions.** A new wallpaper spreads out in a circle from what you clicked, with a ring of scattered characters at its edge, and the sidebar, title bar and panels change with it. The picker unfolds and pushes the chat up. Replies type themselves out. A wallpaper the model applies is frosted: bright wallpapers get pale glass. Picking one from `/theme` tints the panels to suit it. If your system asks for reduced motion, or the browser lacks the View Transitions API, themes switch instantly.

## Agent tools

Tools are off until you connect a folder: run `/workspace` or click **No folder** in the title bar, then paste the folder's full path. Each chat has its own folder, and a chat with no folder can only chat.

| Tool | What it does | Needs your approval? |
|---|---|---|
| `list_dir`, `search_files` | List a folder, search its text | No. Files that look secret are skipped by search |
| `read_file` | Read a file | No, except files that look secret, such as `.env`, keys and credentials |
| `write_file`, `edit_file` | Create, overwrite or edit a file | Yes, and you see the full change first |
| `run_command` | Run a command in the folder | Yes, every time |

**Allow edits for this chat** on an edit card stops asking about edits until you untick it in `/workspace`, disconnect the folder or connect another one. It never covers commands, secret-looking files or anything inside `.git`.

Stop cancels a waiting approval and kills a running command. A turn stops after 30 tool steps; send "continue" to keep going.

### What this protects, and what it does not

- **File tools cannot leave the folder**, including through `..`, absolute paths and links.
- **`run_command` is not sandboxed.** An approved command runs as you and can reach anything you can, including files outside the folder and `.env`. Read each command before allowing it.
- **Files the model reads go to Google or Anthropic.** Don't connect a folder you wouldn't send them.
- **Secret environment variables are hidden from commands**: any name containing KEY, TOKEN, SECRET, PASSWORD, PASSWD, CREDENTIAL or AUTH. A command that needs one, such as a `gh` call relying on `GH_TOKEN`, won't see it. Logins stored in files are not hidden.
- **A file can try to trick the model.** Results are marked as data and the model is told not to obey them, but that is not a guarantee. Approval is the real protection, so be careful with "Allow edits" in a folder you don't trust: edited code can run later, for example when you run its tests.
- **The secret-file list is a pattern match.** It catches common names, not every secret.

## How it works

```
Browser (public/)                     Server (server.js)                 Models
wallpapers.js  draws the ASCII grid   runTurn()  the agent loop          lib/providers.js
app.js         chat, picker, tool  ──▶ streams events over SSE    ──▶    gemini: REST
               cards, approvals    ◀── lib/markers.js parses replies     claude: CLI
                                       lib/tools.js runs tools
```

**The tool protocol is text.** The system prompt lets a model write `[[set_theme:koi-pond]]`, `[[open_theme_picker]]` or `<tool_call>{"name": "...", "args": {...}}</tool_call>`. `MarkerStream` removes these from the stream, even when one is split across chunks. A tool call ends the reply: the harness discards anything after it, runs the tool, adds the result to the chat and calls the model again. Both providers use this same loop, so they follow the same rules, and you can switch models mid-task. The Claude CLI's own tools stay off.

**To add a wallpaper:** add an entry to `public/themes.json` and a scene with the same id to `SCENES` in `public/wallpapers.js`. Models learn about it automatically.

**To add a provider:** add an object with `available()` and `stream()` to `lib/providers.js`.

**To add a tool:** in `lib/tools.js`, add it to `TOOL_NAMES` and `TOOL_DOCS`, add a handler, and give it a case in `prepareCall()` that sets its approval.

## Limits

- One tool call per reply, and each Claude step starts the CLI again, so a long task is slower than in a dedicated coding agent.
- Command output appears when the command ends, not live. Commands cannot take typed input, and a long-running one such as a dev server stops at its timeout.
- Claude gets earlier turns as a transcript, because the CLI runs statelessly here.
- The full history, including tool results, is sent on every step with no compaction, so long tasks use more and more of your quota.
- A single tool call has to fit in one reply, and very long files may need several edits.
- It binds to 127.0.0.1 and rejects requests from other origins. It has no login, so it is for your own machine only.

## Tests

```bash
npm test
```
