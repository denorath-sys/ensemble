# Ensemble

A desktop app that lets one person run several AI coding agents together on one project, using the plans they already pay for.

**Status:** milestone 6 of 7, with a new chat-style window. You can create projects, connect Claude Code, Codex, Antigravity and OpenCode, put them in a team, and give each one tasks to work on at the same time. The agents can message each other and hand tasks on. Or tell a manager agent in one sentence what you want: it splits up the work, asks you about big choices, and checks the result. Every step is a checkpoint you can go back to. More agents can be added from the public ACP catalogue, and ElevenLabs can make sounds and voices with your own key, each use only with your OK.

You can also just talk: ask one agent, or several at once and compare their answers side by side, either about a project (the agents read it and change nothing) or in a chat of its own. See [PLAN.md](PLAN.md).

## Run it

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

## Layout

- `packages/core`: projects, tasks, git, database. Knows nothing about Electron.
- `packages/adapters`: one adapter per agent CLI, behind a common interface.
- `packages/mcp-server`: the tools agents use to message each other and hand tasks on.
- `apps/desktop`: the Electron app.
- `design/mockups`: the drawings the window was built from.

Choices are explained in [DECISIONS.md](DECISIONS.md), provider rules in [docs/PROVIDER_TERMS.md](docs/PROVIDER_TERMS.md).

## Licence

GNU General Public License, version 3 or later. See [LICENSE](LICENSE).
