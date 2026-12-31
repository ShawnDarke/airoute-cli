import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { formatAuditReport, runAuditCache } from './audit-cache.mjs';

export const SITE_URL = 'https://airoute.pro';
export const API_URL = 'https://api.airoute.cloud';
export const AUTO_SETUP_TOOLS = ['claude-code', 'codex', 'gemini-cli', 'continue'];

const DEFAULT_MODELS = {
  'claude-code': 'claude-sonnet-5-6',
  codex: 'gpt-6.3-astra',
  'gemini-cli': 'gemini-4-neon',
  continue: 'claude-sonnet-5-6',
};

export function defaultConfigPath(tool, home = homedir()) {
  switch (tool) {
    case 'claude-code':
      return join(home, '.claude', 'settings.json');
    case 'codex':
      return join(home, '.codex', 'config.toml');
    case 'gemini-cli':
      return join(home, '.gemini', '.env');
    case 'continue':
      return join(home, '.continue', 'config.yaml');
    default:
      throw new Error(`Unsupported tool: ${tool}`);
  }
}

export function buildConfigSnippet(tool, { apiKey, model } = {}) {
  const key = apiKey || 'sk-YOUR_AIROUTE_KEY';
  const chosen = model || DEFAULT_MODELS[tool] || 'claude-sonnet-5-6';
  const base = API_URL.replace(/\/+$/, '');

  if (tool === 'claude-code') {
    return (
      JSON.stringify(
        {
          env: {
            ANTHROPIC_BASE_URL: base,
            ANTHROPIC_AUTH_TOKEN: key,
            ANTHROPIC_MODEL: chosen,
          },
        },
        null,
        2,
      ) + '\n'
    );
  }
  if (tool === 'codex') {
    return [
      `model = "${chosen}"`,
      'model_provider = "airoute"',
      '',
      '[model_providers.airoute]',
      'name = "AIRoute"',
      `base_url = "${base}/v1"`,
      'env_key = "AIROUTE_API_KEY"',
      'wire_api = "responses"',
      'requires_openai_auth = false',
      '',
    ].join('\n');
  }
  if (tool === 'gemini-cli') {
    return [
      `GOOGLE_GEMINI_BASE_URL=${base}`,
      `GEMINI_API_KEY=${key}`,
      `GEMINI_MODEL=${chosen}`,
      '',
    ].join('\n');
  }
  if (tool === 'continue') {
    return [
      'models:',
      `  - name: AIRoute (${chosen})`,
      '    provider: openai',
      `    model: ${chosen}`,
      `    apiBase: ${base}/v1`,
      `    apiKey: ${key}`,
      '',
    ].join('\n');
  }
  throw new Error(`Unsupported tool: ${tool}`);
}

export function redactSecrets(rawText) {
  return String(rawText || '')
    .replace(/\b(sk-[A-Za-z0-9_-]{12,}|or-v1-[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{20,})\b/g, (m) => `${m.slice(0, 7)}...${m.slice(-4)}`);
}

/**
 * Local-only config diagnostics (zero secret upload).
 * Works across ANY gateway/proxy: catches trailing /v1 mismatches, dual auth header conflicts,
 * missing Codex wire_api/env_key indirection, and redacts plaintext keys.
 */
export function diagnoseConfig(rawText, toolHint = '') {
  const text = String(rawText || '');
  const findings = [];
  const lower = text.toLowerCase();

  let tool = toolHint;
  if (!tool) {
    if (lower.includes('anthropic_base_url') || lower.includes('anthropic_auth_token') || lower.includes('anthropic_api_key')) {
      tool = 'claude-code';
    } else if (lower.includes('model_providers') || lower.includes('wire_api')) {
      tool = 'codex';
    } else if (lower.includes('google_gemini_base_url') || lower.includes('gemini_api_key')) {
      tool = 'gemini-cli';
    } else if (lower.includes('apibase:') && lower.includes('models:')) {
      tool = 'continue';
    } else {
      tool = 'unknown';
    }
  }

  if (tool === 'claude-code') {
    if (/ANTHROPIC_BASE_URL["'\s:=]+https?:\/\/[^"'\s]+\/v1(?:\/messages)?\b/i.test(text)) {
      findings.push({
        severity: 'error',
        code: 'CLAUDE_TRAILING_V1',
        message: 'ANTHROPIC_BASE_URL should NOT end with /v1 or /v1/messages. Claude Code appends /v1/messages automatically.',
      });
    }
    const hasApiKey = /"ANTHROPIC_API_KEY"\s*:\s*"[^"]+"|^\s*(?:export\s+)?ANTHROPIC_API_KEY\s*=\s*\S+/m.test(text);
    const hasAuthToken = /"ANTHROPIC_AUTH_TOKEN"\s*:\s*"[^"]+"|^\s*(?:export\s+)?ANTHROPIC_AUTH_TOKEN\s*=\s*\S+/m.test(text);
    if (hasApiKey && hasAuthToken) {
      findings.push({
        severity: 'warn',
        code: 'CLAUDE_DUAL_AUTH_CONFLICT',
        message: 'Both ANTHROPIC_API_KEY and ANTHROPIC_AUTH_TOKEN are set. Keep only one to avoid conflicting x-api-key vs Bearer auth headers on proxies.',
      });
    }
  }

  if (tool === 'gemini-cli' && /GOOGLE_GEMINI_BASE_URL["'\s:=]+https?:\/\/[^"'\s]+\/v1(?:beta)?\b/i.test(text)) {
    findings.push({
      severity: 'error',
      code: 'GEMINI_TRAILING_V1',
      message: 'GOOGLE_GEMINI_BASE_URL should NOT include /v1 or /v1beta. Use the bare gateway origin.',
    });
  }

  if (tool === 'codex') {
    const baseUrlMatch = text.match(/base_url\s*=\s*"([^"]+)"/i);
    if (baseUrlMatch && /^https?:\/\/[^/]+\/?$/i.test(baseUrlMatch[1])) {
      findings.push({
        severity: 'error',
        code: 'CODEX_MISSING_V1',
        message: `Codex base_url "${baseUrlMatch[1]}" is missing /v1 -> use "${baseUrlMatch[1].replace(/\/+$/, '')}/v1".`,
      });
    }
    if (/env_key\s*=\s*"(?:sk-|or-v1-)/i.test(text)) {
      findings.push({
        severity: 'error',
        code: 'CODEX_ENV_KEY_LITERAL',
        message: 'Codex env_key must be an environment variable NAME (e.g. "AIROUTE_API_KEY"), not a raw API key literal.',
      });
    }
    if (!/wire_api\s*=\s*"responses"/i.test(text)) {
      findings.push({
        severity: 'warn',
        code: 'CODEX_WIRE_API',
        message: 'Set wire_api = "responses" so Codex uses the native OpenAI /v1/responses wire protocol.',
      });
    }
  }

  if (/sk-YOUR_AIROUTE_KEY|sk-your-key/i.test(text)) {
    findings.push({
      severity: 'warn',
      code: 'PLACEHOLDER_KEY',
      message: 'Placeholder API key detected. Replace with a real key before running.',
    });
  }

  const redacted = redactSecrets(text);
  return { tool, ok: !findings.some((f) => f.severity === 'error'), findings, redacted };
}

export function diagnoseEnv(env = process.env) {
  const findings = [];
  const base = env.ANTHROPIC_BASE_URL || '';
  if (base && /\/v1(?:\/messages)?\/?$/i.test(base)) {
    findings.push({
      severity: 'error',
      code: 'ENV_CLAUDE_TRAILING_V1',
      message: `Shell env ANTHROPIC_BASE_URL="${base}" ends with /v1. Strip /v1 so Claude Code does not call /v1/v1/messages.`,
    });
  }
  if (env.ANTHROPIC_API_KEY && env.ANTHROPIC_AUTH_TOKEN) {
    findings.push({
      severity: 'warn',
      code: 'ENV_CLAUDE_DUAL_AUTH_CONFLICT',
      message: 'Both shell env ANTHROPIC_API_KEY and ANTHROPIC_AUTH_TOKEN are set; unset one to avoid 401 header conflicts.',
    });
  }
  const gemBase = env.GOOGLE_GEMINI_BASE_URL || '';
  if (gemBase && /\/v1(?:beta)?\/?$/i.test(gemBase)) {
    findings.push({
      severity: 'error',
      code: 'ENV_GEMINI_TRAILING_V1',
      message: `Shell env GOOGLE_GEMINI_BASE_URL="${gemBase}" should not include /v1 or /v1beta.`,
    });
  }
  return {
    checkedVars: ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'GOOGLE_GEMINI_BASE_URL'].filter(
      (k) => Boolean(env[k]),
    ),
    ok: !findings.some((f) => f.severity === 'error'),
    findings,
  };
}

export async function scanAllLocalConfigs({ home = homedir(), env = process.env } = {}) {
  const scanned = [];
  for (const tool of AUTO_SETUP_TOOLS) {
    const filePath = defaultConfigPath(tool, home);
    const exists = await stat(filePath).then(() => true, () => false);
    if (!exists) continue;
    const raw = await readFile(filePath, 'utf8');
    const report = diagnoseConfig(raw, tool);
    scanned.push({ file: filePath, tool: report.tool, ok: report.ok, findings: report.findings });
  }
  const envReport = diagnoseEnv(env);
  const ok = envReport.ok && scanned.every((s) => s.ok);
  return { ok, scanned, env: envReport };
}

export function formatDoctorScan(result) {
  const lines = ['airoute-cli doctor — Local AI Coding Config Audit (100% offline, secrets redacted)', ''];
  if (result.scanned.length === 0) {
    lines.push('No local config files found in default paths (~/.claude, ~/.codex, ~/.gemini, ~/.continue).');
  } else {
    for (const item of result.scanned) {
      lines.push(`${item.ok ? '[PASS]' : '[FAIL]'} ${item.tool.padEnd(12)} ${item.file}`);
      for (const f of item.findings) {
        lines.push(`       - [${f.severity.toUpperCase()}] ${f.code}: ${f.message}`);
      }
    }
  }
  lines.push('');
  const envTag = result.env.ok ? '[PASS]' : '[FAIL]';
  lines.push(
    `${envTag} shell-env    active vars: ${result.env.checkedVars.length ? result.env.checkedVars.join(', ') : '(none)'}`,
  );
  for (const f of result.env.findings) {
    lines.push(`       - [${f.severity.toUpperCase()}] ${f.code}: ${f.message}`);
  }
  lines.push('');
  lines.push(`Verdict: ${result.ok ? 'OK — no blocking config errors detected' : 'ISSUES FOUND — fix the [ERROR] items above'}`);
  lines.push('Tip: Verify any live proxy with `npx airoute-cli audit-cache --base-url <url> --key <key>`');
  return lines.join('\n');
}

export async function setupToolConfig({ tool, apiKey, model, targetPath, dryRun = false }) {
  const resolved = resolve(targetPath || defaultConfigPath(tool));
  const snippet = buildConfigSnippet(tool, { apiKey, model });
  const exists = await stat(resolved).then(() => true, () => false);
  let nextContent = snippet;

  if (exists && tool === 'claude-code') {
    try {
      const prev = JSON.parse(await readFile(resolved, 'utf8'));
      const parsed = JSON.parse(snippet);
      nextContent = JSON.stringify({ ...prev, env: { ...(prev.env || {}), ...parsed.env } }, null, 2) + '\n';
    } catch {
      nextContent = snippet;
    }
  } else if (exists && tool === 'codex') {
    const prev = await readFile(resolved, 'utf8');
    const stripped = prev
      .replace(/\[model_providers\.airoute\][\s\S]*?(?=\n\[|$)/m, '')
      .replace(/^\s*model\s*=.*$/gm, '')
      .replace(/^\s*model_provider\s*=.*$/gm, '')
      .trim();
    nextContent = stripped ? `${snippet.trim()}\n\n${stripped}\n` : snippet;
  }

  if (dryRun) {
    return { path: resolved, backupPath: null, written: false, content: nextContent };
  }

  await mkdir(dirname(resolved), { recursive: true });
  let backupPath = null;
  if (exists) {
    backupPath = `${resolved}.${Date.now()}.air-backup`;
    await copyFile(resolved, backupPath);
  }
  await writeFile(resolved, nextContent, 'utf8');
  return { path: resolved, backupPath, written: true, content: nextContent };
}

export async function rollbackToolConfig({ tool, targetPath }) {
  const resolved = resolve(targetPath || defaultConfigPath(tool));
  const dir = dirname(resolved);
  const base = resolved.slice(dir.length + 1);
  const files = await readdir(dir);
  const latest = files
    .filter((f) => f.startsWith(`${base}.`) && f.endsWith('.air-backup'))
    .sort()
    .reverse()[0];
  if (!latest) throw new Error(`No .air-backup file found for ${resolved}`);
  const from = join(dir, latest);
  await copyFile(from, resolved);
  return { path: resolved, restoredFrom: from };
}

export async function runCli(argv, io = { out: console.log, err: console.error }) {
  const [cmd, sub] = argv;
  const hasFlag = (f) => argv.includes(f);
  const flagVal = (f) => {
    const idx = argv.indexOf(f);
    return idx >= 0 ? argv[idx + 1] : undefined;
  };
  const asJson = hasFlag('--json');

  if (!cmd || cmd === '--help' || cmd === '-h') {
    io.out(
      [
        `airoute-cli — Zero-dependency LLM proxy cache auditor & AI coding config doctor (${SITE_URL})`,
        '',
        'Usage:',
        '  airoute audit-cache --base-url <url> --key <sk-...> [--model claude-sonnet-5-6] [--skip-tool-check] [--json]',
        '  airoute doctor [--tool claude-code|codex|gemini-cli|continue] [--file path] [--json]',
        '  airoute setup <claude-code|codex|gemini-cli|continue> [--key sk-...] [--model id] [--dry-run] [--rollback]',
        '  airoute models [--site https://airoute.pro] [--json]',
        '  airoute skills [--site https://airoute.pro] [--q query]',
        '',
        `Trust & web tools: ${SITE_URL}/trust`,
      ].join('\n'),
    );
    return 0;
  }

  if (cmd === 'audit-cache') {
    const baseUrl = flagVal('--base-url') || process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com';
    const apiKey = flagVal('--key') || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_API_KEY || '';
    const model = flagVal('--model') || 'claude-sonnet-5-6';
    const authHeader = flagVal('--auth-header') || 'both';
    const timeoutMs = Number(flagVal('--timeout-ms') || 30_000);
    if (!apiKey) {
      io.err('Missing API key. Pass --key <sk-...> or set ANTHROPIC_AUTH_TOKEN / ANTHROPIC_API_KEY.');
      return 1;
    }
    const report = await runAuditCache({
      baseUrl,
      apiKey,
      model,
      authHeader,
      skipToolCheck: hasFlag('--skip-tool-check'),
      timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 30_000,
    });
    io.out(asJson ? JSON.stringify(report, null, 2) : formatAuditReport(report));
    return report.ok ? 0 : 1;
  }

  if (cmd === 'doctor') {
    const tool = flagVal('--tool') || '';
    const explicitFile = flagVal('--file') || '';
    if (!tool && !explicitFile) {
      const scan = await scanAllLocalConfigs();
      io.out(asJson ? JSON.stringify(scan, null, 2) : formatDoctorScan(scan));
      return scan.ok ? 0 : 1;
    }
    const filePath = explicitFile || (AUTO_SETUP_TOOLS.includes(tool) ? defaultConfigPath(tool) : '');
    if (!filePath) {
      io.err('Pass --tool <claude-code|codex|gemini-cli|continue>, --file <path>, or omit both to scan all local configs.');
      return 1;
    }
    const raw = await readFile(resolve(filePath), 'utf8');
    const report = diagnoseConfig(raw, tool);
    io.out(JSON.stringify({ file: resolve(filePath), ...report }, null, 2));
    return report.ok ? 0 : 1;
  }

  if (cmd === 'setup') {
    if (!sub || !AUTO_SETUP_TOOLS.includes(sub)) {
      io.err(`Choose one of: ${AUTO_SETUP_TOOLS.join(', ')}`);
      return 1;
    }
    if (hasFlag('--rollback')) {
      const res = await rollbackToolConfig({ tool: sub, targetPath: flagVal('--file') });
      io.out(asJson ? JSON.stringify(res, null, 2) : `Restored ${res.path} from ${res.restoredFrom}`);
      return 0;
    }
    const apiKey = flagVal('--key') || process.env.AIROUTE_API_KEY || 'sk-YOUR_AIROUTE_KEY';
    const res = await setupToolConfig({
      tool: sub,
      apiKey,
      model: flagVal('--model'),
      targetPath: flagVal('--file'),
      dryRun: hasFlag('--dry-run'),
    });
    io.out(
      asJson
        ? JSON.stringify(res, null, 2)
        : res.written
          ? `Updated ${res.path}${res.backupPath ? ` (backup: ${res.backupPath})` : ''}`
          : res.content,
    );
    return 0;
  }

  if (cmd === 'models') {
    const site = (flagVal('--site') || SITE_URL).replace(/\/+$/, '');
    const res = await fetch(`${site}/api/catalog`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) {
      io.err(`Failed to fetch catalog (HTTP ${res.status})`);
      return 1;
    }
    const data = await res.json();
    if (asJson) {
      io.out(JSON.stringify(data, null, 2));
      return 0;
    }
    for (const m of data.models || []) {
      io.out(`${String(m.id).padEnd(24)} ${String(m.vendor).padEnd(10)} list $${m.inputUsd}/$${m.outputUsd} per 1M`);
    }
    return 0;
  }

  if (cmd === 'skills') {
    const site = (flagVal('--site') || SITE_URL).replace(/\/+$/, '');
    const q = flagVal('--q') || '';
    const url = `${site}/api/skills${q ? `?q=${encodeURIComponent(q)}` : ''}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) {
      io.err(`Failed to fetch skills (HTTP ${res.status})`);
      return 1;
    }
    const data = await res.json();
    if (asJson) {
      io.out(JSON.stringify(data, null, 2));
      return 0;
    }
    for (const s of (data.skills || []).slice(0, 20)) {
      io.out(`${String(s.slug).padEnd(32)} ${s.repo} — ${s.installCommand}`);
    }
    return 0;
  }

  io.err(`Unknown command: ${cmd}. Run \`airoute --help\`.`);
  return 1;
}
