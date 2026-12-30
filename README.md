# airoute-cli

Zero-dependency Node.js CLI to diagnose, sanitize, configure, and safely roll back AI coding client configs for **Claude Code**, **OpenAI Codex**, **Gemini CLI**, and **Continue** on [AIRoute](https://airoute.pro).

[![npm version](https://img.shields.io/npm/v/airoute-cli.svg)](https://www.npmjs.com/package/airoute-cli)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org)

## Why this exists

Most "404 Not Found" and "401 Unauthorized" bugs when pointing AI coding CLIs at a custom gateway come down to three silent config traps:

1. **Trailing `/v1` mismatch**: Claude Code (`ANTHROPIC_BASE_URL`) and Gemini CLI (`GOOGLE_GEMINI_BASE_URL`) expect bare `https://api.airoute.cloud` (no `/v1`), while OpenAI Codex (`base_url`) and Continue (`apiBase`) require `https://api.airoute.cloud/v1`.
2. **Codex `env_key` indirection**: `~/.codex/config.toml` expects an environment variable *name* (`env_key = "AIROUTE_API_KEY"`), not a raw `sk-...` secret.
3. **Destructive overwrites**: Hand-editing `~/.claude/settings.json` or `~/.codex/config.toml` accidentally wipes existing themes, MCP servers, or project settings.

`airoute-cli` runs 100% locally (never uploads API keys), automatically creates timestamped `.air-backup` files before touching any config, and supports 1-command rollback.

## Quick Start

```bash
# Run instantly with zero install
npx airoute-cli --help

# Or install globally
npm install -g airoute-cli
airoute --help
```

### 1. Run local config diagnostics (`doctor`)

```bash
# Inspect your Claude Code config locally (secrets are redacted automatically)
npx airoute-cli doctor --tool claude-code

# Inspect Codex config.toml
npx airoute-cli doctor --tool codex

# Or inspect any file path
npx airoute-cli doctor --file ~/.gemini/.env
```

Prefer a browser UI with zero install? Use the offline [AIRoute Config & /v1 Checker](https://airoute.pro/tools/config-check).

### 2. Preview or apply config cleanly (`setup` + `--rollback`)

```bash
# Dry-run preview (touches nothing on disk)
npx airoute-cli setup claude-code --dry-run

# Merge into ~/.claude/settings.json with automatic .air-backup
npx airoute-cli setup claude-code --key sk-YOUR_AIROUTE_KEY

# Restore your previous file in one command
npx airoute-cli setup claude-code --rollback
```

Supported tools:
- `claude-code` -> `~/.claude/settings.json` ([Claude Code setup guide](https://airoute.pro/docs/claude-code))
- `codex` -> `~/.codex/config.toml` ([OpenAI Codex setup guide](https://airoute.pro/docs/codex))
- `gemini-cli` -> `~/.gemini/.env` ([Gemini CLI setup guide](https://airoute.pro/docs/gemini-cli))
- `continue` -> `~/.continue/config.yaml` ([Continue guide](https://airoute.pro/docs/continue))

### 3. Query live models & audited Agent Skills

```bash
# Fetch live model catalog & official list rates from AIRoute
npx airoute-cli models

# Search 86 audited open-source Agent Skills
npx airoute-cli skills --q seo
```

## Remote MCP Server

Want desktop assistants (Antigravity, Claude Desktop, Claude Code, Cursor) to query models, generate images, and search skills directly over Streamable HTTP?

- Endpoint: `https://airoute.pro/api/mcp`
- Official MCP Registry ID: `pro.airoute/mcp`
- Docs & Glama score badge: [https://airoute.pro/docs/mcp](https://airoute.pro/docs/mcp)
- Live pricing feed (Markdown): [https://airoute.pro/pricing.md](https://airoute.pro/pricing.md)
- OpenRouter & LLM gateway benchmarks: [https://airoute.pro/compare/airoute-vs-openrouter](https://airoute.pro/compare/airoute-vs-openrouter)
- Machine-readable index: [https://airoute.pro/llms.txt](https://airoute.pro/llms.txt)

## Tests

```bash
npm test
```

## License

MIT
