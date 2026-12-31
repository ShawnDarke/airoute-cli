# airoute-cli

Zero-dependency Node.js CLI to **audit any Anthropic / Claude API proxy for real `0.1x` prompt caching, silent model swaps, and `tool_use` integrity**, plus an offline config doctor for **Claude Code**, **OpenAI Codex**, **Gemini CLI**, and **Continue**.

[![npm version](https://img.shields.io/npm/v/airoute-cli.svg)](https://www.npmjs.com/package/airoute-cli)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org)

Works with **any** gateway or upstream (Anthropic Direct, OpenRouter, custom New-API / One-API relays, corporate proxies, or [AIRoute](https://airoute.pro)). Runs 100% locally on your machine; your API keys are never uploaded anywhere except the `--base-url` you explicitly target.

## Why this exists

A "50% off" Claude proxy that flattens `/v1/messages` into `/v1/chat/completions` or strips `cache_control` actually costs **~2.3x more** over a 10-turn x 100K-token coding session than native `0.1x` prompt cache reads (`$1.50` vs `$0.645`).

Meanwhile, most local `404` and `401` errors in Claude Code, Codex CLI, and Gemini CLI come from three silent config mistakes:
1. Adding `/v1` to `ANTHROPIC_BASE_URL` or `GOOGLE_GEMINI_BASE_URL` (Claude Code appends `/v1/messages` itself).
2. Setting both `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` at the same time.
3. Putting a raw `sk-...` secret inside Codex's `env_key` field instead of an environment variable name, or omitting `wire_api = "responses"`.

## Quick Start

```bash
# Run directly with zero install (Node 20+)
npx airoute-cli --help

# Or install globally
npm install -g airoute-cli
```

### 1. Audit any Claude / Anthropic proxy in 30 seconds (`audit-cache`)

Runs 4 direct local probes against any `--base-url`:
- **Native `/v1/messages` protocol** (flags OpenAI Chat Completions shims)
- **Real `0.1x` Prompt Cache** (sends a deterministic >1,200-token `cache_control: ephemeral` prefix across 2 turns and checks `cache_read_input_tokens > 0`)
- **Model echo integrity** (flags silent cross-vendor swaps or Opus-to-Haiku downgrades)
- **Native `tool_use` schema preservation** (verifies Claude Code tool blocks stay intact)

```bash
# Audit any proxy or official endpoint directly from your terminal
npx airoute-cli audit-cache \
  --base-url https://your-gateway.example.com \
  --key sk-YOUR_KEY \
  --model claude-sonnet-5-6

# Or reuse ANTHROPIC_BASE_URL and ANTHROPIC_AUTH_TOKEN from your current shell
npx airoute-cli audit-cache

# Machine-readable JSON output for CI or uptime monitors
npx airoute-cli audit-cache --base-url https://api.airoute.cloud --key sk-... --json
```

Example output:

```text
airoute-cli audit-cache — Anthropic /v1/messages Proxy Audit
Target : https://api.airoute.cloud/v1/messages
Model  : claude-sonnet-5-6 (echoed: claude-sonnet-5-6)
Key    : sk-live...9f2a (local direct call only, never uploaded)

[PASS] base_url_format  Clean Anthropic base URL -> https://api.airoute.cloud/v1/messages
[PASS] native_protocol  Native Anthropic /v1/messages response verified (612ms).
[PASS] model_integrity  Echoed model "claude-sonnet-5-6" matches requested "claude-sonnet-5-6".
[PASS] prompt_cache     0.1x Prompt Cache ACTIVE: turn1 created=1624 read=0 -> turn2 cache_read_input_tokens=1624 (428ms).
[PASS] tool_use         Native tool_use block verified ("ping_check", 505ms).

Latency: turn1=612ms | turn2=428ms | tool_use=505ms
10-turn x 100K-token cache math: native 0.1x cache ~$0.43 vs 50%-off proxy with stripped cache ~$1 (2.33x pricier)
Verdict: PASS (proxy preserves native /v1/messages + 0.1x cache)
```

### 2. Offline local config doctor (`doctor`)

Runs 100% offline with automatic secret redaction (`sk-...`, `or-v1-...`, `AIza...`):

```bash
# Auto-scan all local client configs (~/.claude, ~/.codex, ~/.gemini, ~/.continue) + active shell env
npx airoute-cli doctor

# Or target a specific tool or file
npx airoute-cli doctor --tool claude-code
npx airoute-cli doctor --tool codex
npx airoute-cli doctor --file ~/.gemini/.env --json
```

Prefer a browser UI with zero install? Try the offline [Config & `/v1` Checker](https://airoute.pro/tools/config-check).

### 3. Safe setup & 1-command rollback (`setup` + `--rollback`)

Automatically creates timestamped `.air-backup` files before merging changes so existing themes, MCP servers, and local settings stay intact:

```bash
# Preview generated config without writing anything
npx airoute-cli setup claude-code --dry-run

# Merge into ~/.claude/settings.json with automatic .air-backup
npx airoute-cli setup claude-code --key sk-YOUR_AIROUTE_KEY

# Restore your previous file in one command
npx airoute-cli setup claude-code --rollback
```

Supported tools:
- `claude-code` -> `~/.claude/settings.json` ([setup guide](https://airoute.pro/docs/claude-code))
- `codex` -> `~/.codex/config.toml` ([setup guide](https://airoute.pro/docs/codex))
- `gemini-cli` -> `~/.gemini/.env` ([setup guide](https://airoute.pro/docs/gemini-cli))
- `continue` -> `~/.continue/config.yaml` ([setup guide](https://airoute.pro/docs/continue))

### 4. Query live models & audited Agent Skills

```bash
npx airoute-cli models
npx airoute-cli skills --q seo
```

## Remote MCP Server

Connect Claude Desktop, Claude Code, Cursor, or Antigravity directly over Streamable HTTP:
- Endpoint: `https://airoute.pro/api/mcp`
- Official MCP Registry ID: `pro.airoute/mcp`
- Docs: [https://airoute.pro/docs/mcp](https://airoute.pro/docs/mcp)

## Tests

```bash
npm test
```

---

Built and maintained by [AIRoute](https://airoute.pro) ([Trust & 30-second verification](https://airoute.pro/trust) | [Live pricing](https://airoute.pro/pricing.md) | [MIT License](LICENSE)).
