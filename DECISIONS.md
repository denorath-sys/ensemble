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
