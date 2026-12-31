import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  diagnoseConfig,
  diagnoseEnv,
  rollbackToolConfig,
  scanAllLocalConfigs,
  setupToolConfig,
} from '../src/cli.mjs';
import {
  checkModelIntegrity,
  formatAuditReport,
  normalizeMessagesEndpoint,
  runAuditCache,
} from '../src/audit-cache.mjs';

test('diagnoseConfig catches Claude trailing /v1, dual auth conflict, and redacts plaintext keys', () => {
  const report = diagnoseConfig(
    JSON.stringify({
      env: {
        ANTHROPIC_BASE_URL: 'https://api.example.com/v1',
        ANTHROPIC_AUTH_TOKEN: 'sk-1234567890abcdef123456',
        ANTHROPIC_API_KEY: 'sk-abcdef1234567890abcdef',
      },
    }),
    'claude-code',
  );
  assert.equal(report.ok, false);
  const codes = report.findings.map((f) => f.code);
  assert.ok(codes.includes('CLAUDE_TRAILING_V1'));
  assert.ok(codes.includes('CLAUDE_DUAL_AUTH_CONFLICT'));
  assert.ok(!report.redacted.includes('sk-1234567890abcdef123456'));
  assert.ok(report.redacted.includes('sk-1234...3456'));
});

test('diagnoseConfig catches Codex literal key in env_key and missing /v1 on any gateway', () => {
  const report = diagnoseConfig(
    [
      'model = "gpt-6.3-astra"',
      '[model_providers.custom]',
      'base_url = "https://gateway.example.org"',
      'env_key = "sk-badliteralkey123456"',
    ].join('\n'),
    'codex',
  );
  const codes = report.findings.map((f) => f.code);
  assert.ok(codes.includes('CODEX_MISSING_V1'));
  assert.ok(codes.includes('CODEX_ENV_KEY_LITERAL'));
  assert.ok(codes.includes('CODEX_WIRE_API'));
});

test('diagnoseEnv and scanAllLocalConfigs audit local home directory offline', async () => {
  const home = await mkdtemp(join(tmpdir(), 'airoute-home-'));
  try {
    await mkdir(join(home, '.claude'), { recursive: true });
    await writeFile(
      join(home, '.claude', 'settings.json'),
      JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://api.airoute.cloud', ANTHROPIC_AUTH_TOKEN: 'sk-live1234567890abcd' } }),
      'utf8',
    );
    const scan = await scanAllLocalConfigs({
      home,
      env: { ANTHROPIC_BASE_URL: 'https://proxy.example.com/v1' },
    });
    assert.equal(scan.scanned.length, 1);
    assert.equal(scan.scanned[0].ok, true);
    assert.equal(scan.env.ok, false);
    assert.equal(scan.ok, false);
    const envOnly = diagnoseEnv({ ANTHROPIC_API_KEY: 'a', ANTHROPIC_AUTH_TOKEN: 'b' });
    assert.equal(envOnly.findings[0].code, 'ENV_CLAUDE_DUAL_AUTH_CONFLICT');
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('setupToolConfig merges Claude settings.json with backup and rollback', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'airoute-cli-'));
  try {
    const file = join(dir, 'settings.json');
    await writeFile(file, JSON.stringify({ theme: 'light', env: { EXISTING: '1' } }), 'utf8');
    const res = await setupToolConfig({
      tool: 'claude-code',
      apiKey: 'sk-test-key-0001',
      targetPath: file,
    });
    assert.equal(res.written, true);
    assert.ok(res.backupPath);
    const merged = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(merged.theme, 'light');
    assert.equal(merged.env.EXISTING, '1');
    assert.equal(merged.env.ANTHROPIC_BASE_URL, 'https://api.airoute.cloud');

    await rollbackToolConfig({ tool: 'claude-code', targetPath: file });
    const restored = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(restored.env.ANTHROPIC_BASE_URL, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('normalizeMessagesEndpoint handles bare origin, trailing /v1, and full /v1/messages', () => {
  assert.deepEqual(normalizeMessagesEndpoint('https://api.example.com/'), {
    endpoint: 'https://api.example.com/v1/messages',
    cleanBase: 'https://api.example.com',
    hadTrailingV1: false,
    hadFullMessages: false,
  });
  assert.equal(normalizeMessagesEndpoint('https://api.example.com/v1').hadTrailingV1, true);
  assert.equal(
    normalizeMessagesEndpoint('https://api.example.com/v1/messages').endpoint,
    'https://api.example.com/v1/messages',
  );
});

test('checkModelIntegrity catches silent vendor swaps and tier downgrades', () => {
  assert.equal(checkModelIntegrity('claude-sonnet-5-6', 'claude-sonnet-5-6-20261101').status, 'pass');
  assert.equal(checkModelIntegrity('claude-opus-5-6', 'deepseek-v4').status, 'fail');
  assert.equal(checkModelIntegrity('claude-opus-5-6', 'claude-haiku-4-5').status, 'fail');
});

test('runAuditCache passes on native /v1/messages proxy with real 0.1x cache read and tool_use', async () => {
  let call = 0;
  const mockFetch = async () => {
    call += 1;
    if (call === 1) {
      return new Response(
        JSON.stringify({
          id: 'msg_1',
          type: 'message',
          model: 'claude-sonnet-5-6-20261101',
          content: [{ type: 'text', text: 'TURN1_OK' }],
          usage: { input_tokens: 12, output_tokens: 4, cache_creation_input_tokens: 1620, cache_read_input_tokens: 0 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (call === 2) {
      return new Response(
        JSON.stringify({
          id: 'msg_2',
          type: 'message',
          model: 'claude-sonnet-5-6-20261101',
          content: [{ type: 'text', text: 'TURN2_OK' }],
          usage: { input_tokens: 12, output_tokens: 4, cache_creation_input_tokens: 0, cache_read_input_tokens: 1620 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(
      JSON.stringify({
        id: 'msg_3',
        type: 'message',
        model: 'claude-sonnet-5-6-20261101',
        content: [{ type: 'tool_use', id: 'toolu_1', name: 'ping_check', input: { ok: true } }],
        usage: { input_tokens: 40, output_tokens: 15 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const report = await runAuditCache({
    baseUrl: 'https://api.example.com',
    apiKey: 'sk-test-secret-1234567890',
    model: 'claude-sonnet-5-6',
    delayBetweenTurnsMs: 0,
    fetchImpl: mockFetch,
  });

  assert.equal(report.ok, true);
  assert.equal(report.metrics.turn2Usage.cache_read_input_tokens, 1620);
  const formatted = formatAuditReport(report);
  assert.ok(formatted.includes('[PASS] prompt_cache'));
  assert.ok(formatted.includes('[PASS] tool_use'));
  assert.ok(!formatted.includes('sk-test-secret-1234567890'));
});

test('runAuditCache flags OpenAI shim, stripped prompt cache, and silent model swap', async () => {
  let call = 0;
  const mockFetch = async () => {
    call += 1;
    if (call <= 2) {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_fake',
          model: 'deepseek-v4',
          choices: [{ message: { role: 'assistant', content: 'ok' } }],
          usage: { input_tokens: 1650, output_tokens: 5 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(
      JSON.stringify({
        id: 'msg_notool',
        type: 'message',
        model: 'deepseek-v4',
        content: [{ type: 'text', text: 'no tool block' }],
        usage: { input_tokens: 40, output_tokens: 10 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const report = await runAuditCache({
    baseUrl: 'https://shady-proxy.example.com/v1',
    apiKey: 'sk-shady-1234567890abcdef',
    model: 'claude-opus-5-6',
    delayBetweenTurnsMs: 0,
    fetchImpl: mockFetch,
  });

  assert.equal(report.ok, false);
  const byId = Object.fromEntries(report.checks.map((c) => [c.id, c.status]));
  assert.equal(byId.base_url_format, 'warn');
  assert.equal(byId.native_protocol, 'fail');
  assert.equal(byId.model_integrity, 'fail');
  assert.equal(byId.prompt_cache, 'fail');
  assert.equal(byId.tool_use, 'fail');
});
