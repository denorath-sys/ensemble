# Decisions

Newest milestone last. Each entry says what was chosen and why.

## Milestone 1 (2026-12-20)

- **Built-in SQLite (`node:sqlite`) instead of `better-sqlite3`.** It works in Electron 45 (Node 24.24, SQLite 3.54.1, checked by running it). No native module to compile for each system.
- **One database in the app's data folder, not inside each project.** Agents will have write access to project folders. Task state and approvals must not be something an agent can edit.
- **Database versions use `PRAGMA user_version`.** Shipped migrations are never edited. A database from a newer app version is refused, not guessed at.
- **All planned tables exist already.** Only `projects` and `checkpoints` are used so far. The database itself enforces one manager per project and no assigning tasks across projects.
- **Commits are made as "Ensemble".** The app then works without a git identity, and its commits are easy to tell from the user's. Git hooks are skipped for the first commit only.
- **New projects cannot be created inside another repository.** Nested repositories break worktrees.
- **Opening a folder without history asks first.** Files that usually hold secrets (`.env`, keys) are then excluded through `.git/info/exclude`, so the user's own files are not changed. A folder that already has history is not touched at all.
- **Removing a project from the list never deletes files.**
- **The window has no direct access to the system.** It is sandboxed and can only call the fixed list in `apps/desktop/src/api.ts`.
- **App tests use `playwright-core` with the real Electron app.** No extra browser download.
- **The interface is in English**, because the repo is meant to be open source. Translations can come later.
- **npm workspaces.** npm was already installed; nothing here needs more.

### Known gaps

- A moved project can be opened from its new place, but as a new entry: its goal and checkpoint list do not follow.
- The packages are used as source and bundled into the app. Publishing them separately needs a build step.
- Only tested on macOS.

## Milestone 2 (2026-12-20)

Checked against Claude Code 2.1.353.

- **`claude auth login` runs without a terminal**, so there is no `node-pty`. It opens the provider's own page. Ensemble reads only `loggedIn` and `authMethod` from `auth status`, and ignores the account's email.
- **`--bare` is not used**, because it ignores the subscription.
- **No settings files are loaded (`--setting-sources ''`, `--strict-mcp-config`).** With `-p`, a project's own settings could start hooks or servers without asking. The cost: the project's and the user's CLAUDE.md are not read either.
- **Agents get six tools** (read, edit, write, notebooks, shell, web search). Nobody can approve anything during a task yet, so everything else is refused.
- **Shell commands run in Claude Code's sandbox**, with only package registries on the network and no writing to the project's `.git`. If the sandbox cannot start, the task fails instead of running without it.
- **Each agent works in its own git worktree in the app's data folder.** Each task has its own branch. Ensemble commits and merges; agents are told not to.
- **A clash is never merged by guessing.** The project folder stays as it was. Continue brings both versions to the agent, and files that still hold conflict markers are not merged.
- **Unfinished work is committed to the task's branch** on stop, failure, quit and before the next run, so it can be continued.
- **Git hooks are off for every commit and merge Ensemble makes.** They are programs, and a checkpoint must not start any.
- **The user's own unsaved changes are committed only after asking.**
- **Quitting during a task asks first.** The Mac does not go to sleep while a task runs.

### Known gaps

- ~~No real task has run yet.~~ Done on 2026-12-20 with a signed-in account: one task worked, and writing outside the folder, writing to `.git`, reaching the network and opening an app were all blocked.
- The approval level has no effect during a task yet (milestone 5).
- Sign-in needs the browser on the same computer. There is no field for entering a code by hand.
- The Windows installer and Windows process handling are written but have never run.

## Milestone 3 (2026-12-20)

Checked against codex-cli 0.179.0 and Antigravity CLI 1.6.1 (both signed out), and OpenCode 2.6.6 (real tasks with free models).

- **All sign-ins use the CLI's own command** (`codex login`, `agy login`). Both print the page's address and open the browser without a terminal, like Claude Code.
- **Codex threads start read-only and get write access per turn.** Starting one with write access adds the folder as trusted to the user's own Codex settings, which would then load a project's own settings.
- **Codex's sandbox leaves `/tmp` open by default.** We close it, and leave the network off, so it cannot install packages yet.
- **One ACP adapter with a preset per agent.** Instructions go in front of the first message, because the protocol has no place for them.
- **ACP agents run inside a sandbox made by Ensemble (macOS `sandbox-exec`).** It covers the whole program, not only its shell commands. Keys and other agents' sign-ins are not readable.
- **Agents cannot open apps.** A free model started the user's Chrome to check its own page. An app opened through the system also runs outside the sandbox: a test with `open` wrote a file outside the work folder before this rule was added.
- **On Windows and Linux**, Antigravity uses its own `--sandbox` and OpenCode gets no shell commands.
- **Ensemble answers permission requests by rule**: inside the work folder yes, anything else no.
- **OpenCode uses only free models**, so it can never bill. It prefers one whose provider states it keeps no data. The setup card says where the project goes.
- **Git operations take turns within a project**; the agents themselves work in parallel, at most four at once.
- **A removed agent stays in the database**, so old tasks keep their history.

### Checked with real accounts (2026-12-20)

- Claude Code (a paid plan) and Antigravity (Google AI Plus) worked side by side on one project and both results were merged. Both were stopped from writing outside their folder, writing to `.git` and opening an app.
- **An agent that ends its turn right after a refusal is told to go on**, at most three times per task. Antigravity 1.6.1 does this, and without it the task looked finished with the work half done.
- **The app now quits when nothing is running.** A second quit request made inside the first one was lost, so the app stayed open with its database closed. There is an app test for it.

### Known gaps

- Claude Code reports its usage only while it works, so its bars appear after the first task since the app was opened. They come from an undocumented field (`unifiedWindows`).
- ACP agents have full network access, because the sandbox cannot tell the model's traffic from a command's.

## Milestone 4 (2026-12-20)

Connections checked with real programs: Claude Code 2.1.353, Antigravity 1.6.1, OpenCode 2.6.6 and codex-cli 0.179.0 (signed out, so only the connection).

- **The team server speaks MCP over HTTP on 127.0.0.1**, with the official SDK (version 2) on a free port. All four programs accept this, so there is one server and no helper program per agent.
- **Each run gets its own random key**, which stops working when the run ends. The server knows from it who is asking. Claude Code and Codex read the key from an environment variable, because a command line is visible to other programs. Requests from web pages are refused.
- **Four tools: `post_message`, `read_messages`, `list_tasks`, `hand_off_task`.** Left out from the brief's list, on purpose:
  - `claim_task`: agents only run when they have a task, so nobody would be there to claim one. Tasks always have an owner.
  - `report_done`: an agent is done when its run ends, and its closing message is the report.
  - `ask_user` and `request_review`: milestone 5, with the approval cards and the manager.
- **A handed-on task starts after the first one is merged**, so the next agent has the work in its folder. If the first task fails, the next one waits.
- **At most 10 handed-on tasks per request of the user.** Otherwise two agents could keep each other busy until the plans are empty.
- **At the level "Every step", a handed-on task waits for the user.** At the other two it starts by itself.
- **Opening the app never starts work.** Tasks that were next when it closed wait for the user's OK.
- **Messages reach a working agent at once**, as an extra message marked as coming from a teammate. Others get them with their next task. A message alone does not start anybody.
- **An agent that is alone gets no team tools.** They would only cost tokens.
- **The team's text is in `AGENTS.md`; `CLAUDE.md` and `GEMINI.md` point to it.** Ensemble only changes its own marked block, skips links and ignored files, and commits just these files before a task.
- **Agents are told to read `AGENTS.md`.** Claude Code does not load `CLAUDE.md` by itself here, because that setting would also load a project's hooks.
- **Antigravity may use only Ensemble's tool server.** Before this, a server from the user's own Antigravity settings would have been allowed too.

### Checked with real agents (2026-12-20)

- Two OpenCode agents on free models: one wrote a story and handed the web page on; the other built it from that file. About one minute.
- Claude Code and Antigravity, asked in Turkish: Claude added a counter, sent its name as a message and handed a text on; Antigravity wrote it with the right name. About 45 seconds.

### Known gaps

- Antigravity and OpenCode read a teammate's message only after their current turn, not in the middle of it.
- Codex has used a team tool in a test call, not yet in a real task.

## Milestone 5 (2026-12-20)

- **The manager is an ordinary agent with a role of its own.** Any connected program can fill it. It hands parts out with `hand_off_task`, the same tool everybody has, so there is no second way to make tasks.
- **The manager's run ends when the parts are handed out.** It is continued, with its memory, once the team is done. Nothing runs, and no plan is used, while it waits.
- **The check happens in the manager's own copy, with all merged work in it.** It is told that its teammates' summaries are claims, not proof. It can hand out fixes, within the limit of 10 tasks per request.
- **Tasks run at the same time unless one names another in `after`.** The order rules are in `order.ts`, without side effects.
- **A failed part does not stop the request.** The manager hears about it and may hand it out again. What depended on it is cancelled. If the user stopped a part, the manager waits for the user.
- **A question ends the agent's run.** The answer starts the next one. The user may answer hours later, and after a restart. Keeping the tool call open would not survive either.
- **Work done before a question stays on the task's branch** until the task is finished, so the project folder never holds half an answer.
- **Who may ask:** nobody at "Fully automatic" (the tool is not offered), about choices that shape the project at "Big decisions", about every visible choice at "Every step". At the last level the user also starts each part. The manager's check starts by itself, because it belongs to what the user already started.
- **Handed-on work that clashes is combined once without asking.** Parallel teammates clash often, and the user may be away. A clash in a task the user gave directly still waits for the user.
- **Going back adds a commit and a checkpoint.** It can be undone the same way. The user's unsaved changes become a checkpoint first. It is refused while a task runs, or when a file that git ignores would be replaced.
- **The team is told when the user goes back**, because agents remember the files as they were.
- **"Use this team" suggests a manager, a coder and a designer** from what is connected. OpenCode's free models are only suggested when nothing else is connected, because some of them learn from the project.
- **`request_review` is left out.** The manager reviews every request, and an agent can hand a teammate a task to check something.

- **An agent without any sign of life for 15 minutes is stopped**, so a hanging program cannot block a request while the user is away. Its work is kept and the manager is told. The limit is long because a free model was seen writing for minutes without a word.

### Checked with real agents (2026-12-20)

- Claude Code as manager and coder, Antigravity as writer, asked in Turkish: the manager asked one question with four options, continued with the answer, put the two parts in order, then tested the finished game's code itself. 106 seconds.
- Codex on a free ChatGPT account: one small task with a message to a teammate, 26 seconds.
- Three OpenCode agents on free models: the manager split a one-sentence request and agreed on a data format between the parts. After the app was cut off in the middle and opened again, the unfinished part could be started again. It was never finished: three times in a row the coder's free model began its answer and then thought for minutes without a word. OpenCode's own records show that the model was the cause, not Ensemble.

### Known gaps

- The plan to have work reviewed by a different provider is not enforced. It happens when the manager runs on another program than the coder.
- The app shows questions in its window only. There is no notification on a phone.

## Milestone 6 (2026-12-21)

### The agent catalogue

- **The list is the public ACP registry** (https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json), read when the screen opens and kept for when there is no internet. On 2026-12-21 it had 46 entries.
- **Each entry gets a verdict.** *Already in Ensemble* (Claude Code, Codex, Antigravity, OpenCode, whose own adapters give more control than the ACP wrappers), *Not allowed* (wrappers made by someone other than the agent's maker: Amp, pi, GLM), *Tested* (none yet) or *Should work*. Old names marked "Legacy" are left out.
- **Nothing is installed without the user's OK**, and each agent goes into its own folder in Ensemble's data. A download must come over https; when the registry gives a checksum, it must match. 37 of the downloads have none, so the dialog says so. npm packages need Node.js and uv packages need uv on the computer; Ensemble says so instead of installing them.
- **A catalogue agent gets a home folder of its own**, used for its settings, its sign-in and its runs. Ensemble does not know where each agent keeps its data, so the sandbox lets it write only there and in the work folder. The cost: an agent the user already signed in to in a terminal needs one more sign-in in Ensemble.
- **Signing in goes through the protocol.** Ensemble asks the agent for its sign-in methods and runs the agent's own flow, which opens the provider's page. A method that needs a terminal is run in the background. Methods that need an API key are not offered: they bill per use. Values the agent asks to set, such as PATH or NODE_OPTIONS, are dropped, as the protocol advises.
- **Whether it is signed in** is asked through the protocol: `auth/status` where the agent has it, otherwise by opening a session in an empty folder, which sends nothing to a model.

### The estimate

- **Learned, not guessed.** Before and after each task Ensemble reads how full the plan is, where the provider reports it (Codex, Antigravity), and keeps the difference. The estimate is the middle value of the last 12 tasks. Tasks that ran next to another one of the same program, or across a reset, are left out, because their share cannot be told apart.
- **Shown before starting**, under "What this may use": how full each plan is, what a task has taken, and roughly how many more fit. Claude Code does not report how full the plan is, so only its warnings near the limit are shown. Paid tools are listed with what they cost.

### Paid tools (connectors)

- **Two ways in, the account first.** Asked for by the user on 2026-12-21, instead of keys only as the brief said. *Sign in with ElevenLabs* connects to ElevenLabs' hosted creative server (https://api.elevenlabs.io/v1/mcp-creative) with OAuth 2.1 and PKCE: ElevenLabs' own page opens in the browser, and Ensemble never sees the password. *Use an API key instead* stays as the backup: ElevenLabs' local server (`elevenlabs-mcp`, MIT), pinned to 0.12.2 and started with uv. ElevenLabs has marked that local server as replaced by the hosted one.
- **Ensemble is the client either way.** Agents reach the tools through Ensemble's team server, so no key or token reaches an agent or a config file. The sign-in of the user's Claude app (which has its own ElevenLabs connection) is not borrowed: each app signs in for itself.
- **Ensemble introduces itself with a public client metadata document** (CIMD), the only way ElevenLabs accepts clients without registration: the client ID is the https address of `docs/oauth/client.json`. Since 2026-12-21 it is published with GitHub Pages, from the repository's `docs` folder, at https://denorath-sys.github.io/ensemble/oauth/client.json. That address is in the file itself and in `apps/desktop/src/main/oauth-app.ts`. The browser comes back to Ensemble on fixed loopback ports (47615–47617), listed in the document, since it is not known whether ElevenLabs accepts any port.
- **Permissions asked for**: text to speech, flows, image and video generation, voice generation, and reading the user. Not the agent-building or webhook ones. Whether ElevenLabs' creative tools need more must be checked at the first real sign-in.
- **Sign-ins and keys are encrypted with a key from the OS keychain** (Electron's safeStorage) and stored in `keys.json` in Ensemble's data, never in plain text. On Linux without a keyring nothing is saved. A key is kept only when the server starts with it; tokens only when the sign-in finished. Signing out forgets the tokens here; the user can also remove Ensemble's access in their ElevenLabs account settings.
- **Only tools that make something are offered.** Signed in: speech, pictures, sound effects and music (video is left out for now, as it costs the most), and the free list of voices. Agents cannot set the flow, skip the estimate or start a second take: Ensemble sets those, and speech makes one take instead of ElevenLabs' default two. With a key: speech, sound effects, music, and the free tools to find voices and check the balance. Phone calls, voice cloning and agent management are left out either way.
- **The approval card says what it costs**, where the service can tell before: signed in, Ensemble asks ElevenLabs for the price first, which is free. After an approval, Ensemble starts it, waits until it is ready, downloads the files from ElevenLabs' own file hosts only, and tells the agent what was used.
- **Every paid use waits for the user's OK** by default, at every approval level, as a card that says what it costs. The agent's run ends, and it goes on with the result once the user decides, as with questions. The user can turn the asking off per tool. A tool is paid when ElevenLabs marks it with a cost warning.
- **Files the tool returns go into the agent's own folder**, under `media/`, and become part of its work. When the user approves while the agent works on something else, the files wait and are added when the task goes on.

### Checked

- Unit tests: the registry, installing from a local server with and without a matching checksum, signing in through the protocol in both ways, the estimate, and connectors with a stand-in ElevenLabs server.
- App test: add an agent from a stand-in registry, sign in to it, save a key (stored encrypted), give it a task that wants a sound, approve it, and find the file in the project.

### Known gaps

- **No real catalogue agent was installed yet.** Downloading and running a third-party agent on this Mac was refused by the safety check of this session. The user should try one (the PLAN's test for this milestone).
- **The real ElevenLabs servers were not run from Ensemble.** Signing in waits for the client metadata document to be published, and someone has to approve on ElevenLabs' page; the key way needs the user's key and uv. The hosted server's answers were checked by reading an existing flow of the user, which costs nothing; the stand-in follows them.
- Catalogue agents cannot be updated or removed in the app yet.
- If the app closes while an approved paid use runs, the result is lost and the card is shown again. Approving again would pay again.
- The estimate counts tasks, but a request to the manager becomes several tasks. It says so; a per-request figure needs more history.


## New window and chat (2026-12-21)

The user asked for a window that feels like the AI desktop apps people know, and for a way to just talk. Built from the drawings in `design/mockups`, approved by the user.

### The window

- **A project is one conversation.** Each request is a message from the user; the agent's answer, the tasks it became and their states follow it. Questions and paid uses are cards in the stream. Messages between agents are short lines in it.
- **The side panel holds the team, the folder and the checkpoints.** Under 1080 pixels it folds away behind a "Team" button.
- **The goal, the approval level, "Show folder" and "Remove from list" moved into a project menu** behind the level shown at the top ("Asks you about big decisions").
- **Connecting agents moved to one Agents page**, with the catalogue and the paid tools as tabs. A project with no team suggests one, or sends the user there.
- **The start screen is a new project**: "What shall the team make?", a name, the folder, the suggested team and the approval level.
- **Light or dark follows the system**, and can be fixed in Settings. The look is Ensemble's own (green accent), not any provider's.
- **Agents' answers are shown with a small Markdown reader of our own** (paragraphs, lists, headings, code, bold, italic). Nothing is ever shown as HTML.

### Just talking

- **"Just talk" never changes anything.** Each adapter runs its CLI in a read-only mode, checked against the CLIs on this Mac:
  - Claude Code gets only `Read, Glob, Grep, WebSearch` (`--tools`; the names were checked in the init message of 2.1.353, signed out, no usage). Writing is not offered at all.
  - Codex gets the `readOnly` sandbox policy for the turn (from the protocol schema of codex-cli 0.179.0).
  - ACP agents: every edit, delete, move and command is refused, the team's tools are not offered, and on macOS the folder itself is write-protected in Ensemble's sandbox.
- **Each agent keeps its own session per chat** (`--resume`, `thread/resume`, `session/resume`), so it remembers the conversation. An agent that missed part of it (because the user asked another model) is told the last 20 messages it did not see.
- **Asking several at once** sends the same message to each, and shows the answers side by side. "Continue with X" makes X the only one for the next message. Each answer uses that agent's own plan.
- **Chats about a project read its folder.** Chats of their own get an empty folder in Ensemble's data folder, removed with the chat.
- **"Make this a project"** opens the start screen with the chat's first question as the goal.
- Tables: `chats`, `chat_agents`, `chat_messages` (migration 8).

### Licence

- **GPL-3.0-or-later instead of Apache-2.0**, the user's choice. Anyone may use, change and share Ensemble, and changed versions they share must stay open. The paid parts planned for later (templates, team features, themes) can live in a separate closed repository because the user owns the copyright. AGPL-3.0 was mentioned as an option for a future remote mobile version; it can still be chosen before the repository is published.

### Checked

- Unit tests: read-only conversations in all three adapters (nothing written, sessions continued), the chats module (one agent, three at once, catching up, a project chat, stopping, recovery after a restart).
- App tests: all earlier tests rewritten for the new window, plus a chat test: three models compared, continue with one, make it a project, delete it, and talk about a project with and without a team.

### Known gaps

- Answers appear when an agent finishes a message, not word by word.
- A chat cannot be renamed yet, and project chats are one conversation per project.
- Real agents have not answered a chat yet; only the stand-ins have. The flags were checked against the real programs without using any plan.

## Milestone 7: packaging (2026-12-21)

Checked against electron-builder 26.18.0, reading its own settings schema.

- **electron-builder**, with the settings in `apps/desktop/electron-builder.yml`. Everything the app needs is already bundled by electron-vite, so the package holds only `out/` and no `node_modules`. Electron is pinned to an exact version, as electron-builder requires.
- **Files:** for Mac a disk image and a zip, for Apple silicon and Intel; for Windows an installer that lets the user choose the folder, per user, for x64 and arm64; for Linux an AppImage and a `.deb`, for x64 and arm64.
- **The packaged app is locked down with Electron's fuses**: it cannot be run as plain Node, ignores `NODE_OPTIONS` and debugging flags, loads its code only from its own archive and, on Mac and Windows, checks that archive has not been changed. Test switches were already off in the packaged app.
- **The window's files come from `app://ensemble/`, not `file://`.** With the fuse that takes away `file://`'s extra rights, `file://` could not even read the page from the archive. Serving from an own address is what Electron's security guide recommends. Only files inside the app's page folder are served.
- **The Keychain is opened only when a key or sign-in is really saved or read.** Listing the paid tools used to open it, and macOS then asked the user to allow a brand-new app.
- **Not signed or notarized.** There is no Apple Developer ID or Windows certificate. The Mac app is signed ad hoc, which Apple silicon needs to run it at all; users allow it once in System Settings (see README). Signing needs money and the user's decision.
- **The icon** is the sidebar logo, drawn in `apps/desktop/build/icon.svg`. The `.icns` was made with macOS's own `iconutil`.
- **GitHub Actions** run the unit and app tests on macOS, Linux (virtual screen) and Windows for every push, and build all installers into a draft release for a version tag. A person publishes the release.

### Checked

- On this Mac: both Mac disk images and zips were built; the Apple silicon app was copied out of its disk image and the Intel one out of its zip (run under Rosetta), and each was opened with throwaway data. They show the start screen, find the real agents already on this Mac (status only, no plan used) and offer the ElevenLabs sign-in. Signature and fuses were read back.
- Windows and Linux packages were built on this Mac but not run here.
- GitHub Actions run every unit and app test on macOS, Linux and Windows, all passing since 2026-12-21. Getting there found real Windows bugs, now fixed: npm's `.cmd` launchers and `#!` scripts cannot be started directly (programs are now started with cross-spawn on Windows, which quotes each argument for cmd.exe); a folder given by its short name (`RUNNER~1`) looked like part of another repository (folders are now compared by their full native names); and Git for Windows' CRLF line ends made an unchanged team file look changed (the file's own line ends are kept).
- On a Linux test machine without an unlocked keyring, the app test checks that no sign-in is offered; signing in and paid use are tested on macOS and Windows.
- v0.1.0 was published as an unsigned pre-release on 2026-12-21. Its Apple silicon disk image, built by GitHub, was downloaded, checked against SHA256SUMS.txt and opened on this Mac.

### Known gaps

- No automatic updates yet: they need signed builds on Mac.
- The first start of the Intel build under Rosetta took more than 30 seconds; later starts took 4.
- An AppImage on Ubuntu 24.04 and later may need `--no-sandbox`, because of how that system limits Chromium's sandbox. Not tried.
- Windows and Linux have not been tried by a person.
- Mac signing waits for a Developer ID Application certificate and notarization credentials on this Mac (the user has an Apple developer account). Windows signing: SignPath Foundation, free for open source, is the likely way; not applied for yet.

## Local models (2026-12-22)

Checked against LM Studio 0.4.13 and OpenCode 2.6.7 on a Mac with an M1 and 16 GB. Ollama was checked against its documentation and a stand-in only.

- **One agent, "Local model"**, for LM Studio and Ollama. OpenCode does the agent's part (files, commands, the team's tools) and the model runs in the user's own app. Ensemble talks to both apps through their local HTTP servers at the default addresses.
- **OpenCode may use nothing but the chosen model.** Its settings for the run deny every other provider and web search, hide the free models, and turn off sharing. The helper that writes titles used the local model too.
- **OpenCode's public model list is not downloaded.** It was the one connection outside the computer (`models.opencode.ai`, 2 KB sent, 1 MB received). With `OPENCODE_DISABLE_MODELS_FETCH` a run made none. The agent can still open web pages when a task asks for it.
- **Ollama's cloud models are left out**, by `remote_host`, `remote_model` and the `cloud` name ending.
- **Ensemble turns on LM Studio's server** with LM Studio's own `lms server start`, bound to 127.0.0.1, and only when the user presses the button.
- **The context length is 32,768 tokens**, at least 16,384. OpenCode's own instructions and tools take about 4,700. LM Studio's default of 4,096 would cut off the task. Ollama decides this itself, so Ensemble reads it back and says what to change.
- **Ensemble closes only what it opened**: after 10 minutes without work, and when the app quits. A model the user opened is never closed or opened twice.
- **A model that cannot use tools can talk but not work**, and the list says so.
- **The suggested team gives the local model the Writer's place** next to a stronger agent. Alone, it gets every role.
- The chosen model is kept in a new `settings` table (migration 9).

### Checked

- Claude Code as manager and Gemma 4 E4B as writer made a small café page together: Claude handed on the texts, Gemma read the project's rules and wrote `texts.md`, Claude checked it and built `index.html`. 3 minutes 43 seconds, most of it Gemma's.
- Gemma 4 E2B and E4B each wrote a file on their own, in 20 to 62 seconds including opening the model.

### Known gaps

- LM Studio on another port, or with sign-in turned on for its server, is not found.
- Ollama has not been tried with the real program, and nothing here has been tried by hand on Windows or Linux.
- A local model has not been tried as a manager.


## Live answers, results, attachments and notifications (2026-12-22)

- **Live answers.** Each adapter reports a message as far as it has come (`typing`), then the whole message (`text`). Claude Code needs `--include-partial-messages`; Codex sends `item/agentMessage/delta`; ACP agents always send pieces. Live text goes straight to the window and is never stored. A chat answer that is stopped halfway keeps what was written.
- **Attached files are Ensemble's own copies**, in its data folder, up to 25 MB each and 10 at a time. They go when their task or chat goes; files that were never sent go at the next start.
- **For a task they are put in `.ensemble/` in the agent's own copy of the project**, which git is told to ignore, so they never end up in the project by themselves. Reading them from Ensemble's data folder failed in a real run: that path has a space on macOS, and Gemma 4 E4B left out the quotes in `cp`. For the same reason their names have no spaces. Everyone who works on a part of the request gets the files.
- **In a chat they are read where they are**, because a chat may not write to the project folder: `--add-dir` for Claude Code, `additionalDirectories` for ACP agents. Codex may read everywhere anyway.
- **Codex and ACP agents also get the pictures in the message.** Claude Code opens them itself, and makes large ones smaller.
- **An answer that was stopped is told to the agent again** with the next message, as far as the user could read it. Claude Code's own session does not keep it: asked about its half-written story, it said it had not written one.
- **Previews have an address of their own**, `preview://<project id>/`. A page there is a stranger to the app's window, has its own storage, and cannot leave for another address, download anything, or use the camera or microphone. It may load things from the internet, as in a browser. Hidden files and files that usually hold secrets are never served, also not through links.
- **"What changed" compares each checkpoint of the request with the one before it**, so changes by others in between are left out.
- **Notifications** are for finished or stuck requests, questions, steps that wait for an OK, and answers. Only while Ensemble's window is not in front, and they can be turned off in Settings. The dock icon bounces (on Windows and Linux the taskbar flashes) as well, because macOS shows no notifications of unsigned apps.

### Checked

- OpenCode 2.6.7 with Gemma 4 E4B described an attached picture and read an attached note, with live text.
- Claude Code 2.1.353 and Codex 0.179.0, the real programs with a pretend model service on this computer: live text, reading an attached picture, and the picture in the message.
- The app with the real Claude Code and a Claude plan, seven short messages: it described an attached picture, read an attached note, remembered both, was stopped halfway and then knew where its story broke off. First words came after 1 to 4 seconds.
- The app test tries to get out of the preview, and leaves a page in an endless loop: the app keeps working.

### Known gaps

- The notifications themselves have not been seen on a screen; the tests write them to a file. The current downloads are not signed, so on macOS probably only the dock icon will move.
- Projects that need a build step or a server of their own do not run in the preview.
- Files cannot be attached on the "New project" page yet, only once the project is there.
