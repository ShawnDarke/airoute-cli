import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diagnoseConfig, rollbackToolConfig, setupToolConfig } from '../src/cli.mjs';

test('diagnoseConfig catches Claude trailing /v1 and redacts plaintext keys', () => {
  const report = diagnoseConfig(
    JSON.stringify({
      env: {
        ANTHROPIC_BASE_URL: 'https://api.airoute.cloud/v1',
        ANTHROPIC_AUTH_TOKEN: 'sk-1234567890abcdef123456',
      },
    }),
    'claude-code',
  );
  assert.equal(report.ok, false);
  assert.equal(report.findings[0].code, 'CLAUDE_TRAILING_V1');
  assert.ok(!report.redacted.includes('sk-1234567890abcdef123456'));
  assert.ok(report.redacted.includes('sk-1234...3456'));
});

test('diagnoseConfig catches Codex literal sk- key in env_key and missing /v1', () => {
  const report = diagnoseConfig(
    [
      'model = "gpt-6.2-sol"',
      '[model_providers.airoute]',
      'base_url = "https://api.airoute.cloud"',
      'env_key = "sk-badliteralkey123456"',
    ].join('\n'),
    'codex',
  );
  const codes = report.findings.map((f) => f.code);
  assert.ok(codes.includes('CODEX_MISSING_V1'));
  assert.ok(codes.includes('CODEX_ENV_KEY_LITERAL'));
  assert.ok(codes.includes('CODEX_WIRE_API'));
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
