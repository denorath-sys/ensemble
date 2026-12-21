# Ensemble: plan

Status: **approved 2026-12-20**. Milestone 1 is built. Milestones 2 and 3 are built and tested. Claude Code, Antigravity, OpenCode and Codex did real tasks. Milestones 4, 5 and 6 are built and tested, the window was rebuilt as a chat with a "just talk" mode, and milestone 7 (packaging) is built (2026-12-21); a real catalogue agent and the real ElevenLabs server are still to be tried (see DECISIONS.md). The user is at sea and cannot test, so Claude does the testing. Written 2026-12-20.

## 1. This Mac

| Item | Found |
|---|---|
| System | macOS 27.2.1, Apple M1, 16 GB RAM, 53 GB free |
| Ready | Node 26.0.0, npm 11.12.1, git 2.54.0 (name and email set), Homebrew, Xcode 27.3 |
| Claude Code | 2.1.353, installed 2026-12-20 with the official installer. Not signed in |
| Codex CLI | Not installed. 0.179.0 was tried in a throwaway folder, signed out |
| Gemini CLI | Not installed (latest on npm: 0.74.1), and not the right tool any more, see 2.1 |

Milestone 1 needs no CLI. Milestone 2 needs Claude Code installed and signed in. Milestone 3 needs the other two.

## 2. Where the brief has to change

### 2.1 Gemini CLI becomes Antigravity CLI
Since 18 June 2026, Gemini CLI does not work with free, Google AI Pro or Google AI Ultra accounts; it is for enterprise licences and API keys. Personal plans moved to **Antigravity CLI** (`agy`). The third adapter will drive `agy`. It still reads `GEMINI.md` and `AGENTS.md`.

### 2.2 Subscription rules differ per provider

| Provider | What its own pages say today | Effect on Ensemble |
|---|---|---|
| Google | Running unmodified `agy` through a third-party UI, ACP or headless mode **is permitted**. Using its tokens elsewhere is not. | Clear. |
| Anthropic | A product may run the **unmodified** Claude Code binary if each user signs in with their own account, under the Commercial Terms. A product may **not** offer Claude.ai login itself, handle tokens, remove any sign-in method, or use the Claude name or logo as its own branding. | Workable, with care over wording. |
| OpenAI | Codex app-server sign-in is tolerated for local and open-source apps, but "has never been permitted for commercial or hosted services". | Free open-source core: fine. **Paid version: blocked until OpenAI agrees.** |

Consequences:
- The button reads "Set up Claude Code" and starts Claude Code's own sign-in, not "Sign in with Claude". Same pattern for all three.
- If a CLI is already set up with an API key, we show "this bills per use". We do not block it, because Anthropic forbids removing sign-in methods.
- OpenAI's suggested replacement, Sign in with ChatGPT, makes the app hold tokens and call the API itself. That breaks your first hard constraint and does not run Codex, so I would not use it.
- Open source first. Before anything paid ships, ask OpenAI and Anthropic in writing. This is my reading of their pages, not legal advice.

### 2.3 Usage is more visible than the brief assumes
Codex reports percent used and reset time, `agy usage --json` reports quota, and Claude Code emits rate-limit events that can include utilisation. We can show real "how full is each plan" bars. "X–Y hours of work" stays a labelled estimate.

### 2.4 Smaller changes
- **No `node-pty` at first.** All three CLIs have a JSON mode, which is more reliable than reading a terminal. Add it only if a sign-in command turns out to need a terminal.
- **Roles do not go in the shared instruction files.** Those are committed, so three agents with three roles would conflict at every merge. The files hold the goal, team and rules; each agent gets its own role at start. Existing files keep their content; we only manage a marked block.
- **Worktrees do not solve images and audio.** Git cannot merge binary files, so each role owns folders, and an overlap goes to the manager or to you.
- **Privacy notice for Google.** On personal plans Google may use and review interactions unless the user opts out. The setup screen will say so.

### 2.5 Any model, not just three (added at your request, 2026-12-20)
Claude, ChatGPT and Gemini were examples. Ensemble should run whatever the user has. Three ways in:

| Way in | Covers | Cost to the user |
|---|---|---|
| **Own agent with its own sign-in** | Claude Code, Codex, Antigravity, GitHub Copilot, Cursor, Grok Build, Mistral Vibe, Kimi Code, Qwen Code, Junie, Kiro and others | Their plan with that provider |
| **OpenCode with an API key** | Models with no usable plan, through its provider catalogue (DeepSeek, OpenRouter and so on) | **Bills per use** |
| **OpenCode with a local model** | Open models through Ollama or LM Studio | Free, but needs a strong computer |

This works because of **ACP**, an open protocol for driving coding agents. Its public registry lists 46 entries today (a few are duplicates or retired). One ACP adapter covers them, instead of one adapter each.

Limits, stated plainly:
- **"All" means all that can be connected, not all tested.** The catalogue marks each agent *Tested*, *Should work* or *Not allowed*. Testing one needs an account with that provider.
- **Some plans forbid this use.** Z.ai limits its GLM plan to tools it approves; Alibaba's Coding Plan bars automated use. Each agent's terms are checked before it gets *Tested*.
- **Your "no API keys" rule stays the default.** API-key models are optional, off until the user adds one, and labelled "bills per use". OpenCode keeps that key, not us.
- **Local models on this Mac** (16 GB) are limited to small ones: fine for simple tasks, weak as manager or main coder.
- **Not all at once.** Default is up to 4 agents working in parallel; the rest wait for tasks.
- Nothing from the registry is installed without the user confirming that agent.

Use of the wider choice: a review goes to a model from a **different provider** than the one that did the work, when one is available. Image, audio and video models are not coding agents, so they still come in as connectors (milestone 6).

## 3. Architecture

Electron + TypeScript, as you proposed. Tauri would need a Rust toolchain and a second language for no gain here.

```
apps/desktop          Electron window: board, setup, approvals
packages/core         orchestrator, SQLite, git worktrees, checkpoints
packages/adapters     Claude Code, Codex, and one ACP adapter for all others; a fake one for tests
packages/mcp-server   team tools (messages, tasks, approvals)
```

The three packages never import from the app, so they can be open source alone. A paid layer would live in a separate repo.

**How each CLI is driven** (from current docs; `--help` checked for Claude Code only, the others when installed)

| | Run | Approvals | Sign-in / check | Resume |
|---|---|---|---|---|
| Claude Code | `claude -p` with stream-json in and out | `--permission-prompt-tool` pointing at our MCP server | `claude auth login` / `auth status` | `--resume <id>` |
| Codex | `codex app-server` over stdio | approval requests in the protocol | `codex login` / `login status` | thread id |
| Antigravity | `agy acp`, fallback `agy -p` with stream-json | ACP permission requests (to verify) | `agy login` / `login --status` | `--conversation <id>` |
| Any other ACP agent | its ACP command from the registry | same as above | differs per agent | if the agent supports it |

Claude Code and Codex keep their own adapters. Their ACP versions are wrappers, and the direct route gives better control over approvals and usage data.

Claude Code's `--bare` flag is ruled out: it ignores subscription sign-in.

**Other choices**
- The team MCP server listens on 127.0.0.1 only, with a separate random token per agent, so it knows who is speaking.
- ElevenLabs and similar tools run **behind** our MCP server. Their keys stay in the OS keychain, never reach an agent or a config file, and paid calls can be held for approval.
- Runs live in a background process, not the window. Task state and session ids are in SQLite, so a restart continues where it stopped.
- A rollback adds a new commit that restores the old state. History is never erased, so a rollback can itself be undone.
- "Fully automatic" means no questions about the project. Agents still stay inside their worktree, and we never use the CLIs' skip-all-permissions flags.
- Tables: `projects`, `agents`, `sessions`, `tasks`, `messages`, `approvals`, `checkpoints`, `events`, `usage_samples`.
- npm workspaces, Vitest. Licence: GPL-3.0-or-later (changed from Apache-2.0 on 2026-12-21, see DECISIONS.md).

## 4. Milestones

| # | Build | You test |
|---|---|---|
| 1 | Repo, app window, create/open project, database, `DECISIONS.md`, `docs/PROVIDER_TERMS.md` | Open the app, create a project, quit, reopen: it is still there |
| 2 | Claude Code adapter: setup button, status, one task in a worktree, live card | Give it a small task, watch the card, see the commit |
| 3 | Codex adapter, general ACP adapter (proven with Antigravity and OpenCode), manual roles, usage bars where the agent reports them | Run three agents on three small tasks at once |
| 4 | Team MCP server, generated instruction files | Two agents hand a task to each other on a toy project |
| 5 | Manager agent, three approval levels, checkpoints, rollback | One sentence in, a small app out; then roll back one step |
| 6 | Agent catalogue screen, estimate screen, connector screen with ElevenLabs | Add one new agent from the catalogue; add your key, approve one sound, see the cost warning |
| 6b | New chat-style window from `design/mockups`; just talking with one or several agents; GPL-3.0 | Ask three models one question and compare |
| 7 | Packaging for macOS, Windows, Linux, README | Install from the packaged file |

Each stop ends with a short summary of what works, what does not and what to test. Adapter tests run against the fake agent, so they use none of your plans.

## 5. Main risks

1. **Provider terms change often.** Google rewrote its rules this month. Adapters are separate, so one can be switched off without breaking the rest.
2. **CLI output changes between versions.** Each adapter records the versions it was tested with and warns on others.
3. **Plans drain faster.** The manager and the coder both default to Claude. The manager can be moved to another provider.
4. **Windows and Linux cannot be tested on this Mac.** Milestone 7 needs CI builds and someone to try them.
5. **Agents differ in quality and features.** Some will not report usage, resume or ask for approval properly. The catalogue shows what each one supports, and an agent that cannot ask for approval is not offered in the "ask at every step" level.
6. **Signed installers cost money.** Without an Apple Developer ID and a Windows certificate, users see security warnings.

## 6. Needed from you

1. Approval of this plan, including Antigravity instead of Gemini CLI and optional API-key models.
2. ~~Before milestone 3: which AI plans you have, from any provider.~~ Answered 2026-12-20: ChatGPT Free and Google AI Plus, besides Claude. OpenAI's pricing page lists Codex outside its desktop app only from Plus upwards. Antigravity works on Google AI Plus, with a weekly limit.

## Sources (read 2026-12-20)

- Anthropic: https://code.claude.com/docs/en/legal-and-compliance and https://code.claude.com/docs/en/headless
- Agent SDK and `claude -p` on plans: https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan
- OpenAI: https://learn.chatgpt.com/docs/app-server and https://developers.openai.com/siwc
- Google: https://antigravity.google/terms/ , https://antigravity.google/docs/faq/ , https://antigravity.google/docs/cli/headless/
- Gemini CLI status: https://github.com/google-gemini/gemini-cli
- ACP registry: https://agentclientprotocol.com/get-started/registry
- OpenCode providers and local models: https://opencode.ai/docs/providers/
- Copilot over ACP: https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server
- Plan restrictions, from search summaries, to be read in full before use: https://docs.z.ai/devpack/usage-policy and https://www.alibabacloud.com/help/model-studio/coding-plan
