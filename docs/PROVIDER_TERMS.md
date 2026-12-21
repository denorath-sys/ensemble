# Provider terms to re-check before every release

Rules for using a personal subscription through another app change often. This is a working note, not legal advice. Last read: **2026-12-21**.

| Provider | What we rely on | Check again at |
|---|---|---|
| Anthropic (Claude Code) | A product may run the unmodified binary under the Commercial Terms, if each user signs in with their own account. No Claude.ai login in our UI, no handling of tokens, no removing a sign-in method, no Claude name or logo in our branding. | https://code.claude.com/docs/en/legal-and-compliance |
| Anthropic (plan limits) | `claude -p` draws from the user's plan limits. A planned change is paused, not cancelled. | https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan |
| OpenAI (Codex) | App-server sign-in may continue in local and open-source apps. It "has never been permitted for commercial or hosted services". | https://learn.chatgpt.com/docs/app-server (Auth endpoints) |
| OpenAI (plans) | The pricing page lists Codex in the CLI from Plus upwards. Free and Go mention only the desktop app. A free account worked on 2026-12-20, but do not promise that. | https://learn.chatgpt.com/docs/pricing |
| OpenCode (free models) | Free chat models "require OpenCode", so they are only used through it. Offers are for a limited time, and some providers use the data to improve their models. Full terms still to be read. | https://opencode.ai/docs/zen/ |
| ElevenLabs (connector) | The user signs in on ElevenLabs' own page to its hosted MCP server, with Ensemble's public client metadata document; or uses their own API key with ElevenLabs' local server. Every use costs credits. Go, Starter and Creator plans have a limit of 1,000 generations a day through MCP. | https://elevenlabs.io/docs/agents-platform/operate/hosted-mcp and https://elevenlabs.io/terms-of-use |
| Google (Antigravity CLI) | Running the unmodified CLI through a third-party UI, ACP or headless mode is permitted. Using its tokens elsewhere, or using it as a raw model proxy, is not. | https://antigravity.google/terms/ |

## Before anything paid ships

- [ ] Written answer from OpenAI about driving Codex from a commercial app.
- [ ] Written answer from Anthropic confirming our reading.

## Before an agent is marked "Tested" in the catalogue

- [ ] Its terms were read in full, and a row was added above.
- Known to need care, from search summaries only: GLM Coding Plan (https://docs.z.ai/devpack/usage-policy) and Alibaba Coding Plan (https://www.alibabacloud.com/help/model-studio/coding-plan).
