# Ensemble

A desktop app that lets one person run several AI coding agents together on one project, using the plans they already pay for.

**Status:** milestone 1 of 7. You can create and open projects. There are no agents yet. See [PLAN.md](PLAN.md).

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
| `npm test` | Core tests |
| `npm run typecheck` | Type check |
| `npm run test:app` | Builds the app and drives it like a user, with throwaway data. Screenshots go to `e2e-output/` |

## Layout

- `packages/core`: projects, git, database. Knows nothing about Electron.
- `apps/desktop`: the Electron app.

Choices are explained in [DECISIONS.md](DECISIONS.md), provider rules in [docs/PROVIDER_TERMS.md](docs/PROVIDER_TERMS.md).

## Licence

Apache-2.0
