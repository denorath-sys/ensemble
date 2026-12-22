<p align="center">
  <img alt="Ensemble: your AI agents, working as one team. Three lights join in one bright core." src="docs/images/hero.png" width="880">
</p>

<p align="center">
  <a href="https://github.com/denorath-sys/ensemble/releases"><img alt="Download" src="https://img.shields.io/github/v/release/denorath-sys/ensemble?include_prereleases&label=download&color=1f6b55"></a>
  <a href="https://github.com/denorath-sys/ensemble/actions/workflows/ci.yml"><img alt="Tests" src="https://github.com/denorath-sys/ensemble/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="Licence: GPL-3.0" src="https://img.shields.io/badge/licence-GPL--3.0-1f6b55"></a>
  <img alt="macOS, Windows, Linux" src="https://img.shields.io/badge/macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-555">
</p>

A desktop app that lets one person run several AI coding agents together on one project, using the plans they already pay for.

<p align="center">
  <img alt="One sentence to the manager: it splits up the work, Codex and OpenCode work at the same time, and the manager checks the result" src="docs/images/demo.gif" width="880">
  <br><a href="https://denorath-sys.github.io/ensemble/ensemble-demo.mp4">Watch the whole video (44 seconds)</a>
</p>

## What it does

- **A team from different providers.** Claude Code, Codex, Antigravity, OpenCode, and more from the public ACP catalogue, each running with its own sign-in and its own plan. Ensemble never sees or copies your passwords or tokens.
- **Models on your own computer.** A model in LM Studio or Ollama can join the team next to Claude Code or Codex. It needs no account and no plan, and what it works on is not sent to a model provider. (New since v0.1.0, in the next release.)
- **One sentence to a manager.** It splits up the work, hands the parts to the others, asks you about big choices, and checks the result.
- **Agents that work at the same time** and message each other or hand tasks on. You see every step, and can stop or continue any of them.
- **Every step is a checkpoint** you can go back to. Nothing is lost.
- **Just talk.** Ask one agent, or several at once and compare their answers side by side. Nothing on your computer is changed.
- **See the result in the app.** A page the team made runs right next to the conversation, pictures and sounds show there too, and you can read what changed. (Next release.)
- **Give pictures and files along**, such as a screenshot of something you like: choose, drop or paste them. (Next release.)
- **Answers appear while they are written**, and a notification tells you when work is done or an agent has a question. (Next release.)
- **How much of each plan is left**, right next to each agent.
- **Paid tools** such as ElevenLabs for sounds and voices, with your own account, each use only with your OK.

<table>
  <tr>
    <td width="50%"><img alt="Three models answer the same question side by side" src="docs/images/compare-dark.png"></td>
    <td width="50%"><img alt="The Agents page: each connected agent with how much of its plan is used" src="docs/images/agents.png"></td>
  </tr>
  <tr>
    <td align="center">Ask three models at once</td>
    <td align="center">Your agents, and what is left of each plan</td>
  </tr>
</table>

<sub>The pictures and the video show the real app; the agents' answers in them are demo content, and the waiting time is shortened.</sub>

**Status:** a first test release. All 7 milestones are built and tested on macOS, Windows and Linux; only macOS has been tried by hand so far. See [PLAN.md](PLAN.md) and [DECISIONS.md](DECISIONS.md).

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

The app's test for local models uses a stand-in for LM Studio, so neither LM Studio nor a model is needed.

| Command | Does |
|---|---|
| `npm run dev` | App with live reload |
| `npm test` | Core and adapter tests. They use a stand-in CLI, so no account or plan is needed |
| `npm run typecheck` | Type check |
| `npm run test:app` | Builds the app and drives it like a user, with throwaway data. Screenshots go to `e2e-output/` |
| `npm run package:mac -w @ensemble/desktop` | Disk images and zips for both kinds of Mac, in `apps/desktop/release/` |
| `node apps/desktop/e2e/packaged.mjs <app> <folder>` | Opens a packaged app with throwaway data and looks at its screens |

GitHub runs the tests on macOS, Linux and Windows for every push. Pushing a tag such as `v0.1.0` builds every installer and puts them in a draft release, which a person checks and publishes.

The README's pictures come from `node apps/desktop/e2e/showcase/shots.mjs` (on a Mac, after `npm run build`): the real app, with stand-in agents giving the demo answers in `apps/desktop/e2e/showcase/demo.json`. The video and the GIF come from `record.mjs` and then `video.mjs` in the same folder (needs ffmpeg and Chrome).

## Layout

- `packages/core`: projects, tasks, git, database. Knows nothing about Electron.
- `packages/adapters`: one adapter per agent CLI, behind a common interface.
- `packages/mcp-server`: the tools agents use to message each other and hand tasks on.
- `apps/desktop`: the Electron app.
- `design/mockups`: the drawings the window was built from.

Choices are explained in [DECISIONS.md](DECISIONS.md), provider rules in [docs/PROVIDER_TERMS.md](docs/PROVIDER_TERMS.md).

## Licence

GNU General Public License, version 3 or later. See [LICENSE](LICENSE).
