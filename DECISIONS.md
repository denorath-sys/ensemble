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
