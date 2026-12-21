# Ensemble

A desktop app that lets one person run several AI coding agents together on one project, using the plans they already pay for.

**Status:** all 7 milestones built. Test builds for macOS, Windows and Linux; only macOS has been tried by hand. You can create projects, connect Claude Code, Codex, Antigravity and OpenCode, put them in a team, and give each one tasks to work on at the same time. The agents can message each other and hand tasks on. Or tell a manager agent in one sentence what you want: it splits up the work, asks you about big choices, and checks the result. Every step is a checkpoint you can go back to. More agents can be added from the public ACP catalogue, and ElevenLabs can make sounds and voices with your own key, each use only with your OK.

You can also just talk: ask one agent, or several at once and compare their answers side by side, either about a project (the agents read it and change nothing) or in a chat of its own. See [PLAN.md](PLAN.md).

## Install

Download the file for your computer from the [releases page](https://github.com/denorath-sys/ensemble/releases):

| Computer | File |
|---|---|
| Mac with Apple silicon (M1 and later) | `Ensemble-…-mac-arm64.dmg` |
| Mac with Intel | `Ensemble-…-mac-x64.dmg` |
| Windows | `Ensemble-…-win-x64.exe` (or `-win-arm64.exe`) |
| Linux | `Ensemble-…-linux-amd64.deb`, or the `.AppImage` |

Ensemble is not signed with an Apple or Microsoft certificate yet, so the first start asks once:

- **Mac:** open the disk image and drag Ensemble to Applications. When you first open it, macOS says it cannot check the app. Open **System Settings → Privacy & Security**, scroll down, and choose **Open Anyway** next to Ensemble.
- **Windows:** SmartScreen may say "Windows protected your PC". Choose **More info**, then **Run anyway**.
- **Linux:** on Ubuntu 24.04 and later the `.deb` is the better choice; an AppImage may need `--no-sandbox` there.

The first time you save a key or sign in to a paid tool, macOS asks whether Ensemble may use its Keychain. Choose **Always Allow**.

Then connect the agents you have on the **Agents** page. Ensemble installs and signs in to each one with the provider's own program and page.

`SHA256SUMS.txt` on the releases page lists each file's checksum.

## Run it from the source

Needs Node 22.13 or newer, and git.

```bash
npm install
npm start
```

The first start downloads Electron.

## Develop

| Command | Does |
|---|---|
| `npm run dev` | App with live reload |
| `npm test` | Core and adapter tests. They use a stand-in CLI, so no account or plan is needed |
| `npm run typecheck` | Type check |
| `npm run test:app` | Builds the app and drives it like a user, with throwaway data. Screenshots go to `e2e-output/` |
| `npm run package:mac -w @ensemble/desktop` | Disk images and zips for both kinds of Mac, in `apps/desktop/release/` |
| `node apps/desktop/e2e/packaged.mjs <app> <folder>` | Opens a packaged app with throwaway data and looks at its screens |

GitHub runs the tests on macOS, Linux and Windows for every push. Pushing a tag such as `v0.1.0` builds every installer and puts them in a draft release, which a person checks and publishes.

## Layout

- `packages/core`: projects, tasks, git, database. Knows nothing about Electron.
- `packages/adapters`: one adapter per agent CLI, behind a common interface.
- `packages/mcp-server`: the tools agents use to message each other and hand tasks on.
- `apps/desktop`: the Electron app.
- `design/mockups`: the drawings the window was built from.

Choices are explained in [DECISIONS.md](DECISIONS.md), provider rules in [docs/PROVIDER_TERMS.md](docs/PROVIDER_TERMS.md).

## Licence

GNU General Public License, version 3 or later. See [LICENSE](LICENSE).
