import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';

export const SITE_URL = 'https://airoute.pro';
export const API_URL = 'https://api.airoute.cloud';
export const AUTO_SETUP_TOOLS = ['claude-code', 'codex', 'gemini-cli', 'continue'];

const DEFAULT_MODELS = {
  'claude-code': 'claude-sonnet-5-5',
  codex: 'gpt-6.2-sol',
  'gemini-cli': 'gemini-4-neon',
  continue: 'claude-sonnet-5-5',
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
  const chosen = model || DEFAULT_MODELS[tool] || 'claude-sonnet-5-5';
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

/**
 * Local-only config diagnostics (zero secret upload).
 * Detects trailing /v1 mismatches, missing env_key indirection, and redacts plaintext sk- keys.
 */
export function diagnoseConfig(rawText, toolHint = '') {
  const text = String(rawText || '');
  const findings = [];
  const lower = text.toLowerCase();

  let tool = toolHint;
  if (!tool) {
    if (lower.includes('anthropic_base_url') || lower.includes('anthropic_auth_token')) tool = 'claude-code';
    else if (lower.includes('model_providers') || lower.includes('wire_api')) tool = 'codex';
    else if (lower.includes('google_gemini_base_url') || lower.includes('gemini_api_key')) tool = 'gemini-cli';
    else if (lower.includes('apibase:') && lower.includes('models:')) tool = 'continue';
    else tool = 'unknown';
  }

  if (tool === 'claude-code' && /ANTHROPIC_BASE_URL["'\s:=]+https?:\/\/[^"'\s]+\/v1\b/i.test(text)) {
    findings.push({
      severity: 'error',
      code: 'CLAUDE_TRAILING_V1',
      message: 'ANTHROPIC_BASE_URL should NOT end with /v1. Claude Code appends /v1/messages automatically; use https://api.airoute.cloud.',
    });
  }
  if (tool === 'gemini-cli' && /GOOGLE_GEMINI_BASE_URL["'\s:=]+https?:\/\/[^"'\s]+\/v1(?:beta)?\b/i.test(text)) {
    findings.push({
      severity: 'error',
      code: 'GEMINI_TRAILING_V1',
      message: 'GOOGLE_GEMINI_BASE_URL should NOT include /v1 or /v1beta. Use bare https://api.airoute.cloud.',
    });
  }
  if (tool === 'codex') {
    if (/base_url\s*=\s*"https:\/\/api\.airoute\.cloud\/?"/i.test(text)) {
      findings.push({
        severity: 'error',
        code: 'CODEX_MISSING_V1',
        message: 'Codex base_url MUST include /v1 -> https://api.airoute.cloud/v1.',
      });
    }
    if (/env_key\s*=\s*"sk-/i.test(text)) {
      findings.push({
        severity: 'error',
        code: 'CODEX_ENV_KEY_LITERAL',
        message: 'Codex env_key must be an environment variable NAME (e.g. "AIROUTE_API_KEY"), not a raw sk-... key.',
      });
    }
    if (!/wire_api\s*=\s*"responses"/i.test(text)) {
      findings.push({
        severity: 'warn',
        code: 'CODEX_WIRE_API',
        message: 'Set wire_api = "responses" so Codex uses the native OpenAI /v1/responses endpoint.',
      });
    }
  }
  if (/sk-YOUR_AIROUTE_KEY|sk-your-key/i.test(text)) {
    findings.push({
      severity: 'warn',
      code: 'PLACEHOLDER_KEY',
      message: 'Placeholder API key detected. Replace with a real key from https://airoute.pro/dashboard/keys.',
    });
  }

  const redacted = text.replace(/sk-[A-Za-z0-9_-]{12,}/g, (m) => `${m.slice(0, 7)}...${m.slice(-4)}`);
  return { tool, ok: !findings.some((f) => f.severity === 'error'), findings, redacted };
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
        `airoute-cli — Zero-dependency config helper & doctor for AIRoute (${SITE_URL})`,
        '',
        'Usage:',
        '  airoute doctor [--tool claude-code|codex|gemini-cli|continue] [--file path] [--json]',
        '  airoute setup <claude-code|codex|gemini-cli|continue> [--key sk-...] [--model id] [--dry-run] [--rollback]',
        '  airoute models [--site https://airoute.pro] [--json]',
        '  airoute skills [--site https://airoute.pro] [--q query]',
        '',
        `Docs & web tools: ${SITE_URL}/tools/config-check`,
      ].join('\n'),
    );
    return 0;
  }

  if (cmd === 'doctor') {
    const tool = flagVal('--tool') || '';
    const filePath = flagVal('--file') || (AUTO_SETUP_TOOLS.includes(tool) ? defaultConfigPath(tool) : '');
    if (!filePath) {
      io.err('Pass --tool <claude-code|codex|gemini-cli|continue> or --file <path>.');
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
