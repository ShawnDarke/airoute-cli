/**
 * Local-only Anthropic /v1/messages proxy auditor.
 * Runs directly from the developer's machine to any user-specified base URL.
 * API keys are NEVER sent to AIRoute or any third party other than the chosen target --base-url.
 */

const CACHEABLE_BLOCK_PARAGRAPH =
  'Anthropic prompt caching requires a deterministic prefix exceeding 1,024 tokens marked with cache_control ephemeral. ' +
  'When an LLM proxy flattens /v1/messages into /v1/chat/completions or strips cache_control metadata, ' +
  'coding agents like Claude Code re-pay full input token rates on every turn instead of 0.1x cache read rates. ' +
  'This deterministic audit corpus verifies native /v1/messages protocol fidelity, cache creation and read token accounting, ' +
  'model echo integrity, and structured tool_use block preservation without mutating local files or uploading credentials. ';

export function buildDeterministicCachePrefix(repeatCount = 26) {
  const blocks = [];
  for (let i = 1; i <= repeatCount; i += 1) {
    blocks.push(`[Section ${String(i).padStart(2, '0')}] ${CACHEABLE_BLOCK_PARAGRAPH}`);
  }
  return blocks.join('\n');
}

export function normalizeMessagesEndpoint(baseUrl) {
  const raw = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!raw) throw new Error('Missing --base-url (or ANTHROPIC_BASE_URL).');
  const hadTrailingV1 = /\/v1$/i.test(raw);
  const hadFullMessages = /\/v1\/messages$/i.test(raw);
  const endpoint = hadFullMessages ? raw : hadTrailingV1 ? `${raw}/messages` : `${raw}/v1/messages`;
  const cleanBase = raw.replace(/\/v1(\/messages)?$/i, '');
  return { endpoint, cleanBase, hadTrailingV1, hadFullMessages };
}

export function maskApiKey(key) {
  const s = String(key || '').trim();
  if (!s) return '(missing)';
  if (s.length <= 10) return `${s.slice(0, 3)}...`;
  return `${s.slice(0, 7)}...${s.slice(-4)}`;
}

export function checkModelIntegrity(requestedModel, echoedModel) {
  if (!echoedModel) {
    return { status: 'warn', detail: 'Response omitted top-level "model" field; cannot verify model identity.' };
  }
  const req = String(requestedModel).toLowerCase().replace(/^anthropic\//, '');
  const got = String(echoedModel).toLowerCase().replace(/^anthropic\//, '');

  // Exact match or dated snapshot match (e.g. claude-sonnet-5-6 -> claude-sonnet-5-6-20261101)
  if (got === req || got.startsWith(`${req}-`) || req.startsWith(`${got}-`)) {
    return { status: 'pass', detail: `Echoed model "${echoedModel}" matches requested "${requestedModel}".` };
  }

  // Detect obvious cross-vendor / tier swap
  const suspiciousVendors = ['deepseek', 'kimi', 'moonshot', 'qwen', 'glm', 'gpt-', 'gemini', 'llama', 'mistral'];
  if (suspiciousVendors.some((v) => got.includes(v)) && req.includes('claude')) {
    return {
      status: 'fail',
      detail: `Model mismatch: requested "${requestedModel}" but upstream echoed "${echoedModel}" (possible silent swap).`,
    };
  }
  if ((req.includes('opus') || req.includes('fable')) && (got.includes('haiku') || got.includes('sonnet'))) {
    return {
      status: 'fail',
      detail: `Tier downgrade detected: requested "${requestedModel}" but upstream echoed "${echoedModel}".`,
    };
  }
  return {
    status: 'warn',
    detail: `Echoed model "${echoedModel}" differs from requested "${requestedModel}" (verify snapshot alias with provider).`,
  };
}

export function estimateTenTurnCachePenalty({ inputPer1M = 2.0, cacheWriteMult = 1.25, cacheReadMult = 0.1 } = {}) {
  // 10 turns over a 100k-token repo context (0.1M tokens per turn)
  const contextM = 0.1;
  const nativeUsd = contextM * inputPer1M * (cacheWriteMult + 9 * cacheReadMult);
  const brokenFullPriceUsd = contextM * inputPer1M * 10;
  const brokenHalfOffUsd = brokenFullPriceUsd * 0.5;
  return {
    nativeUsd: Number(nativeUsd.toFixed(3)),
    brokenFullPriceUsd: Number(brokenFullPriceUsd.toFixed(3)),
    brokenHalfOffUsd: Number(brokenHalfOffUsd.toFixed(3)),
    multiplierVsHalfOff: Number((brokenHalfOffUsd / nativeUsd).toFixed(2)),
  };
}

function buildAuthHeaders(apiKey, authHeader = 'both') {
  const headers = {
    'content-type': 'application/json',
    'anthropic-version': '2023-06-01',
    'anthropic-beta': 'prompt-caching-2024-07-31',
  };
  if (authHeader === 'x-api-key' || authHeader === 'both') {
    headers['x-api-key'] = apiKey;
  }
  if (authHeader === 'bearer' || authHeader === 'both') {
    headers.authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

async function postJson(fetchImpl, url, headers, body, timeoutMs) {
  const started = performance.now();
  const res = await fetchImpl(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const latencyMs = Math.round(performance.now() - started);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { ok: res.ok, status: res.status, latencyMs, json, text: text.slice(0, 400) };
}

export async function runAuditCache({
  baseUrl,
  apiKey,
  model = 'claude-sonnet-5-6',
  authHeader = 'both',
  skipToolCheck = false,
  timeoutMs = 30_000,
  delayBetweenTurnsMs = 800,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!apiKey || !String(apiKey).trim()) {
    throw new Error('Missing API key. Pass --key <sk-...> or set ANTHROPIC_AUTH_TOKEN / ANTHROPIC_API_KEY.');
  }

  const { endpoint, cleanBase, hadTrailingV1 } = normalizeMessagesEndpoint(baseUrl);
  const headers = buildAuthHeaders(String(apiKey).trim(), authHeader);
  const cachePrefix = buildDeterministicCachePrefix(26);
  const checks = [];

  if (hadTrailingV1) {
    checks.push({
      id: 'base_url_format',
      status: 'warn',
      detail: `Base URL ends with /v1. Audited ${endpoint}, but Claude Code expects ANTHROPIC_BASE_URL="${cleanBase}" (without /v1).`,
    });
  } else {
    checks.push({
      id: 'base_url_format',
      status: 'pass',
      detail: `Clean Anthropic base URL -> ${endpoint}`,
    });
  }

  const makeCachePayload = (prompt) => ({
    model,
    max_tokens: 24,
    temperature: 0,
    system: [
      {
        type: 'text',
        text: cachePrefix,
        cache_control: { type: 'ephemeral' },
      },
    ],
    messages: [{ role: 'user', content: prompt }],
  });

  // Turn 1: Warm / create cache
  const turn1 = await postJson(
    fetchImpl,
    endpoint,
    headers,
    makeCachePayload('Reply with exactly: TURN1_OK'),
    timeoutMs,
  );

  if (!turn1.ok || !turn1.json) {
    checks.push({
      id: 'native_protocol',
      status: 'fail',
      detail: `POST ${endpoint} failed (HTTP ${turn1.status}, ${turn1.latencyMs}ms): ${turn1.text || 'empty response'}`,
    });
    return {
      ok: false,
      endpoint,
      model,
      keyPreview: maskApiKey(apiKey),
      checks,
      metrics: { turn1LatencyMs: turn1.latencyMs, turn2LatencyMs: null },
      costImpact: estimateTenTurnCachePenalty(),
    };
  }

  const isOpenAiShim = Array.isArray(turn1.json.choices) && !Array.isArray(turn1.json.content);
  const isNativeAnthropic =
    !isOpenAiShim &&
    (turn1.json.type === 'message' || Array.isArray(turn1.json.content)) &&
    typeof turn1.json.usage === 'object' &&
    turn1.json.usage !== null;

  if (!isNativeAnthropic) {
    checks.push({
      id: 'native_protocol',
      status: 'fail',
      detail: isOpenAiShim
        ? 'Endpoint returned OpenAI Chat Completions JSON ("choices") instead of native Anthropic /v1/messages.'
        : 'Response missing native Anthropic "content" or "usage" fields.',
    });
  } else {
    checks.push({
      id: 'native_protocol',
      status: 'pass',
      detail: `Native Anthropic /v1/messages response verified (${turn1.latencyMs}ms).`,
    });
  }

  // Model integrity check
  const modelCheck = checkModelIntegrity(model, turn1.json.model);
  checks.push({ id: 'model_integrity', ...modelCheck });

  // Brief pause before Turn 2 so cache write settles upstream
  if (delayBetweenTurnsMs > 0) {
    await new Promise((r) => setTimeout(r, delayBetweenTurnsMs));
  }

  // Turn 2: Verify cache_read_input_tokens > 0
  const turn2 = await postJson(
    fetchImpl,
    endpoint,
    headers,
    makeCachePayload('Reply with exactly: TURN2_OK'),
    timeoutMs,
  );

  const u1 = turn1.json.usage || {};
  const u2 = (turn2.json && turn2.json.usage) || {};
  const created1 = Number(u1.cache_creation_input_tokens || 0);
  const read1 = Number(u1.cache_read_input_tokens || 0);
  const read2 = Number(u2.cache_read_input_tokens || 0);
  const created2 = Number(u2.cache_creation_input_tokens || 0);

  if (!turn2.ok || !turn2.json) {
    checks.push({
      id: 'prompt_cache',
      status: 'fail',
      detail: `Turn 2 failed (HTTP ${turn2.status}, ${turn2.latencyMs}ms): ${turn2.text || 'empty response'}`,
    });
  } else if (read2 > 0) {
    checks.push({
      id: 'prompt_cache',
      status: 'pass',
      detail: `0.1x Prompt Cache ACTIVE: turn1 created=${created1} read=${read1} -> turn2 cache_read_input_tokens=${read2} (${turn2.latencyMs}ms).`,
    });
  } else if (created1 > 0 && read2 === 0) {
    checks.push({
      id: 'prompt_cache',
      status: 'warn',
      detail: `Turn 1 wrote cache (${created1} tokens) but Turn 2 read 0 (created=${created2}). Upstream may be load-balancing across unpinned accounts or breaking prefix locality.`,
    });
  } else {
    checks.push({
      id: 'prompt_cache',
      status: 'fail',
      detail: `Prompt Cache STRIPPED or unsupported: turn1 created=${created1}, turn2 cache_read_input_tokens=0. A 10-turn coding loop costs ~2.3x more than advertised even on a 50%-off proxy.`,
    });
  }

  // Probe 4: Native Anthropic tool_use schema check
  let toolLatencyMs = null;
  if (!skipToolCheck) {
    const toolRes = await postJson(
      fetchImpl,
      endpoint,
      headers,
      {
        model,
        max_tokens: 96,
        temperature: 0,
        tools: [
          {
            name: 'ping_check',
            description: 'Return ok=true to verify native Anthropic tool_use support.',
            input_schema: {
              type: 'object',
              properties: { ok: { type: 'boolean' } },
              required: ['ok'],
            },
          },
        ],
        tool_choice: { type: 'tool', name: 'ping_check' },
        messages: [{ role: 'user', content: 'Call ping_check with ok=true.' }],
      },
      timeoutMs,
    );
    toolLatencyMs = toolRes.latencyMs;
    const blocks = Array.isArray(toolRes.json?.content) ? toolRes.json.content : [];
    const hit = blocks.find((b) => b && b.type === 'tool_use' && b.name === 'ping_check');
    if (toolRes.ok && hit && typeof hit.input === 'object') {
      checks.push({
        id: 'tool_use',
        status: 'pass',
        detail: `Native tool_use block verified ("${hit.name}", ${toolRes.latencyMs}ms).`,
      });
    } else if (!toolRes.ok) {
      checks.push({
        id: 'tool_use',
        status: 'fail',
        detail: `tool_use probe failed (HTTP ${toolRes.status}, ${toolRes.latencyMs}ms): ${toolRes.text || 'empty response'}`,
      });
    } else {
      checks.push({
        id: 'tool_use',
        status: 'fail',
        detail: 'Upstream returned 200 OK but omitted a valid Anthropic tool_use content block (Claude Code tool calls may break).',
      });
    }
  }

  const hasFail = checks.some((c) => c.status === 'fail');
  return {
    ok: !hasFail,
    endpoint,
    model,
    echoedModel: turn1.json.model || null,
    keyPreview: maskApiKey(apiKey),
    checks,
    metrics: {
      turn1LatencyMs: turn1.latencyMs,
      turn2LatencyMs: turn2.latencyMs,
      toolLatencyMs,
      turn1Usage: {
        input_tokens: Number(u1.input_tokens || 0),
        output_tokens: Number(u1.output_tokens || 0),
        cache_creation_input_tokens: created1,
        cache_read_input_tokens: read1,
      },
      turn2Usage: {
        input_tokens: Number(u2.input_tokens || 0),
        output_tokens: Number(u2.output_tokens || 0),
        cache_creation_input_tokens: created2,
        cache_read_input_tokens: read2,
      },
    },
    costImpact: estimateTenTurnCachePenalty(),
  };
}

export function formatAuditReport(report) {
  const icon = (s) => (s === 'pass' ? '[PASS]' : s === 'warn' ? '[WARN]' : '[FAIL]');
  const lines = [
    'airoute-cli audit-cache — Anthropic /v1/messages Proxy Audit',
    `Target : ${report.endpoint}`,
    `Model  : ${report.model}${report.echoedModel ? ` (echoed: ${report.echoedModel})` : ''}`,
    `Key    : ${report.keyPreview} (local direct call only, never uploaded)`,
    '',
  ];
  for (const c of report.checks) {
    lines.push(`${icon(c.status)} ${c.id.padEnd(16)} ${c.detail}`);
  }
  lines.push('');
  const m = report.metrics;
  lines.push(
    `Latency: turn1=${m.turn1LatencyMs}ms` +
      (m.turn2LatencyMs != null ? ` | turn2=${m.turn2LatencyMs}ms` : '') +
      (m.toolLatencyMs != null ? ` | tool_use=${m.toolLatencyMs}ms` : ''),
  );
  if (report.costImpact) {
    lines.push(
      `10-turn x 100K-token cache math: native 0.1x cache ~$${report.costImpact.nativeUsd} vs 50%-off proxy with stripped cache ~$${report.costImpact.brokenHalfOffUsd} (${report.costImpact.multiplierVsHalfOff}x pricier)`,
    );
  }
  lines.push(`Verdict: ${report.ok ? 'PASS (proxy preserves native /v1/messages + 0.1x cache)' : 'FAIL (see failing checks above)'}`);
  lines.push('Built by AIRoute (MIT) · https://airoute.pro/trust');
  return lines.join('\n');
}
