# Ensemble: working notes

- Speak Turkish with the user, a non-technical solo developer. Code, docs and the app's interface are in English.
- Read PLAN.md first. Build one milestone at a time and end each with a short summary.
- The user is at sea and cannot test the app (2026-12-20). Claude does all testing. Only signing in to a provider is left to the user.
- Record non-obvious choices in DECISIONS.md. Re-read docs/PROVIDER_TERMS.md before touching sign-in or adapters.
- Confirm CLI flags from that CLI's own `--help` and current docs, never from memory.
- Never read, copy or store a provider's tokens.
- Before a stop, run `npm run typecheck`, `npm test` and `npm run test:app` (they can run side by side), and look at the screenshots in `e2e-output/`.
