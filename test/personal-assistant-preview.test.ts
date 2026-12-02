import test from 'node:test';
import assert from 'node:assert/strict';
import { createPersonalPlatformHandler } from '../src/personal-candidate/runtime-http.ts';
import type { PersonalConfig } from '../src/personal-candidate/config.ts';
import type { AssistantExtractor } from '../src/personal-candidate/openai-assistant.ts';
import type { CaptureExtractor } from '../src/platform/capture.ts';
import { PlatformError } from '../src/platform/domain.ts';
import { createArkCaptureExtractor } from '../src/platform/ark-capture.ts';
import { MemoryPort } from './helpers/platform.ts';

const config: PersonalConfig = {
  ownerId: 'fixture-owner',
  ownerEmail: 'fixture-owner@example.invalid',
  spaceId: 'fixture-space',
  databaseName: 'synthetic',
  baseURL: 'https://personal.example.invalid',
  approval: 'personal-manual-v1',
  allowedTypes: ['todo', 'journal'],
};
const binding = { ownerId: config.ownerId, spaceId: config.spaceId };
const input = {
  text: '【合成资料】稍后整理书桌。',
  kind: 'todo',
  timeZone: 'Asia/Shanghai',
  confirmSend: true,
};
const draft = { title: '整理书桌', body: '稍后整理书桌。', date: null };
const modelConfig = {
  provider: 'volcengine-ark',
  baseURL: 'https://ark.cn-beijing.volces.com/api/v3',
  model: 'fixture-only',
  dataScope: 'current-message-only',
  monthlyBudgetMinor: null,
};
const fixtureSecret = 'fixture-secret-not-a-real-key';

function completion(result: unknown) {
  return Response.json({
    id: 'fixture-turn', object: 'chat.completion', created: 1, model: modelConfig.model,
    choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(result) }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
  });
}

function setup(options: {
  assistantCapture?: CaptureExtractor | (() => CaptureExtractor);
  allowedTypes?: PersonalConfig['allowedTypes'];
  storageVerified?: boolean;
} = {}) {
  const repository = new MemoryPort();
  let principal: { userId: string; email: string } | null = { userId: config.ownerId, email: config.ownerEmail };
  let writeChecks = 0;
  let beforeOwnerRead: (() => void) | undefined;
  const handle = () => createPersonalPlatformHandler({
    repository,
    config: { ...config, allowedTypes: options.allowedTypes ?? config.allowedTypes },
    storageVerified: options.storageVerified ?? true,
    assistantCapture: typeof options.assistantCapture === 'function' ? options.assistantCapture() : options.assistantCapture,
    sessions: { read: async () => { beforeOwnerRead?.(); return principal; } },
    assertWritable: async () => { writeChecks++; throw new Error('preview must not access the writer'); },
  });
  return {
    setPrincipal(value: typeof principal) { principal = value; },
    beforeOwnerRead(action: () => void) { beforeOwnerRead = action; },
    async send(path: string, body?: unknown, init: { headers?: HeadersInit; signal?: AbortSignal } = {}) {
      const headers = new Headers({
        host: new URL(config.baseURL).host,
        origin: config.baseURL,
        'content-type': 'application/json',
      });
      new Headers(init.headers).forEach((value, key) => headers.set(key, value));
      const response = await handle()(new Request(config.baseURL + '/api/platform/personal/assistant/' + path, {
        method: body === undefined ? 'GET' : 'POST',
        body: body === undefined ? undefined : JSON.stringify(body),
        headers,
        signal: init.signal,
      }));
      assert.match(response.headers.get('cache-control') ?? '', /no-store/);
      return { status: response.status, body: await response.json() };
    },
    assertNoWrites() {
      assert.equal(writeChecks, 0);
      assert.equal(repository.rows.size, 0);
      assert.equal(repository.receipts.size, 0);
      assert.equal(repository.events.length, 0);
    },
  };
}

test('the personal assistant reports model unconfigured on the real personal dispatch path', async () => {
  const f = setup();
  const result = await f.send('status');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, {
    binding,
    model: { configured: false, mode: null },
    allowedKinds: ['todo', 'life'],
  });
  const preview = await f.send('preview', input);
  assert.equal(preview.status, 503);
  assert.equal(preview.body.error.code, 'AI_NOT_CONFIGURED');
  f.assertNoWrites();
});

test('the locked SDK returns one strictly checked synthetic draft bound to the original space', async () => {
  let calls = 0;
  let secretReads = 0;
  const extractor = createArkCaptureExtractor(modelConfig, {
    mode: 'synthetic-sdk-test',
    getSecret: async () => { secretReads++; return fixtureSecret; },
    fetch: async (url, init) => {
      calls++;
      assert.equal(String(url), modelConfig.baseURL + '/chat/completions');
      assert.equal(init?.redirect, 'error');
      const request = JSON.parse(String(init?.body));
      assert.equal(request.max_tokens, 512);
      assert.ok(JSON.stringify(request.messages).includes(input.text));
      assert.ok(!('tools' in request));
      assert.doesNotMatch(String(init?.body), /fixture-owner|fixture-space|fixture-secret/);
      return completion(draft);
    },
  });
  const f = setup({ assistantCapture: extractor });
  const status = await f.send('status');
  assert.deepEqual(status.body.model, { configured: false, mode: 'synthetic-sdk-test' });
  assert.equal(secretReads, 0);
  const result = await f.send('preview', input);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.binding, binding);
  assert.deepEqual(result.body.preview.fields, draft);
  assert.equal(result.body.preview.adapter, 'ai-sdk-synthetic-test-v1');
  assert.equal(result.body.preview.singleItemOnly, true);
  assert.doesNotMatch(JSON.stringify(result.body), /fixture-secret/);
  assert.equal(calls, 1);
  assert.equal(secretReads, 1);
  f.assertNoWrites();
});

test('same-mode Ark generations are checked across status, before sending and before returning data', async () => {
  let generation = 1;
  let calls = 0;
  let rotateInFlight = false;
  const makeExtractor = (): AssistantExtractor => {
    const selected = generation;
    return {
      aiMode: 'synthetic-sdk-test',
      supportsDispatchFence: true,
      async selectConfigurationFence() { return { generation: selected, isCurrent: () => generation === selected }; },
      provenance: { provider: 'volcengine-ark', model: modelConfig.model, mode: 'synthetic-sdk-test',
        configurationRevision: selected, materialRevision: selected },
      async assertCurrent() {
        if (generation !== selected) throw new PlatformError(409, 'CAPTURE_CONFIGURATION_CHANGED', 'fixture rotated');
      },
      async extract() {
        calls++;
        if (rotateInFlight) generation++;
        return { fields: draft, adapter: 'ai-sdk-synthetic-test-v1' };
      },
    };
  };
  const f = setup({ assistantCapture: makeExtractor });
  const first = await f.send('status');
  const revision = first.body.model.configurationRevision;
  assert.equal(typeof revision, 'string');
  assert.doesNotMatch(JSON.stringify(first.body), /fixture-only|materialRevision/);
  assert.equal(calls, 0);
  const matched = await f.send('preview', { ...input, expectedConfigurationRevision: revision });
  assert.equal(matched.status, 200);
  assert.equal(matched.body.configurationRevision, revision);
  assert.equal(calls, 1);

  generation++;
  const next = await f.send('status');
  const nextRevision = next.body.model.configurationRevision;
  assert.equal(next.body.model.mode, first.body.model.mode);
  assert.deepEqual(next.body.allowedKinds, first.body.allowedKinds);
  assert.notEqual(nextRevision, revision);
  const stale = await f.send('preview', { ...input, expectedConfigurationRevision: revision });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, 'CAPTURE_CONFIGURATION_CHANGED');
  assert.equal(calls, 1);
  rotateInFlight = true;
  const interrupted = await f.send('preview', { ...input, expectedConfigurationRevision: nextRevision });
  assert.equal(interrupted.status, 409);
  assert.equal(interrupted.body.error.code, 'CAPTURE_CONFIGURATION_CHANGED');
  assert.equal(interrupted.body.preview, undefined);
  assert.equal(calls, 2);
  f.assertNoWrites();
});

test('real Ark dispatch with a verified generation rejects a lost owner or rotated witness before transport', async () => {
  let generation = 1;
  let calls = 0;
  let change: 'owner' | 'configuration' | undefined;
  const makeExtractor = (): AssistantExtractor => {
    const selected = generation;
    const base = createArkCaptureExtractor(modelConfig, {
      mode: 'synthetic-sdk-test',
      async getSecret() {
        if (change === 'owner') f.setPrincipal(null);
        if (change === 'configuration') generation++;
        return fixtureSecret;
      },
      fetch: async () => { calls++; return completion(draft); },
    });
    return {
      ...base,
      provenance: { provider: 'volcengine-ark', model: modelConfig.model, mode: 'synthetic-sdk-test',
        configurationRevision: selected, materialRevision: selected },
      async selectConfigurationFence() { return { generation: selected, isCurrent: () => generation === selected }; },
    };
  };
  const f = setup({ assistantCapture: makeExtractor });
  const revision = (await f.send('status')).body.model.configurationRevision;
  assert.equal(typeof revision, 'string');
  assert.equal((await f.send('preview', { ...input, expectedConfigurationRevision: revision })).status, 200);
  assert.equal(calls, 1);
  change = 'owner';
  const revoked = await f.send('preview', { ...input, expectedConfigurationRevision: revision });
  assert.equal(revoked.status, 401);
  assert.equal(revoked.body.preview, undefined);
  assert.equal(calls, 1);
  f.setPrincipal({ userId: config.ownerId, email: config.ownerEmail });
  change = 'configuration';
  const rotated = await f.send('preview', { ...input, expectedConfigurationRevision: revision });
  assert.equal(rotated.status, 409);
  assert.equal(rotated.body.preview, undefined);
  assert.equal(calls, 1);
  f.assertNoWrites();

  // The existing adapter's provenance is insufficient without an authoritative
  // synchronous witness. Its approved current-request behavior still works.
  change = undefined;
  const { selectConfigurationFence: _missing, ...unfenced } = makeExtractor();
  const compatible = setup({ assistantCapture: unfenced });
  assert.equal((await compatible.send('status')).body.model.configurationRevision, undefined);
  assert.equal((await compatible.send('preview', input)).status, 200);
  assert.equal(calls, 2);
  compatible.assertNoWrites();
});

test('a live Ark runtime without an authoritative witness stays closed if model approval can change during the owner wait', async () => {
  let approved = true;
  let credentialReads = 0;
  let calls = 0;
  const extractor = createArkCaptureExtractor(modelConfig, {
    mode: 'approved-live',
    externalCallsApproved: true,
    dataTransmissionApproved: true,
    callBudgetApproved: true,
    async assertCurrent() {
      if (!approved) throw new PlatformError(409, 'CAPTURE_CONFIGURATION_CHANGED', 'fixture approval revoked');
    },
    async getSecret() { credentialReads++; return fixtureSecret; },
    fetch: async () => { calls++; return completion(draft); },
  });
  const f = setup({ assistantCapture: extractor });
  f.beforeOwnerRead(() => { if (credentialReads > 0) approved = false; });
  const status = await f.send('status');
  const preview = await f.send('preview', input);
  assert.equal(calls, 0);
  assert.deepEqual(status.body.model, { configured: false, mode: null });
  assert.equal(credentialReads, 0);
  assert.equal(preview.status, 503);
  assert.equal(preview.body.error.code, 'AI_NOT_CONFIGURED');
  assert.equal(preview.body.preview, undefined);
  f.assertNoWrites();
});

test('authentication, origin, consent, input and module gates prevent any model use', async () => {
  let calls = 0;
  const extractor: CaptureExtractor = {
    aiMode: 'synthetic-sdk-test',
    async extract() { calls++; return { fields: draft, adapter: 'ai-sdk-synthetic-test-v1' }; },
  };
  const f = setup({ assistantCapture: extractor, allowedTypes: ['todo'] });
  assert.deepEqual((await f.send('status')).body.allowedKinds, ['todo']);
  assert.equal((await f.send('preview', { ...input, kind: 'life' })).status, 403);
  assert.equal((await f.send('preview', { ...input, confirmSend: false })).body.error.code, 'ASSISTANT_CONSENT_REQUIRED');
  assert.equal((await f.send('preview', { ...input, ownerId: 'forged' })).status, 400);
  assert.equal((await f.send('preview', input, { headers: { origin: 'https://other.example.invalid' } })).status, 403);
  assert.equal((await f.send('preview', input, { headers: { authorization: 'Bearer example-token' } })).status, 403);
  assert.equal((await f.send('status?token=invalid')).status, 400);
  assert.equal((await f.send('confirm', input)).status, 404);
  f.setPrincipal({ userId: 'other', email: 'other@example.invalid' });
  assert.equal((await f.send('preview', input)).status, 403);
  f.setPrincipal(null);
  assert.equal((await f.send('status')).status, 401);
  assert.equal((await f.send('preview', input)).status, 401);
  assert.equal(calls, 0);
  f.assertNoWrites();
});

test('dedicated assistant preview remains closed when owner storage cannot be verified', async () => {
  const f = setup({ storageVerified: false });
  assert.equal((await f.send('status')).status, 503);
  assert.equal((await f.send('preview', input)).status, 503);
  f.assertNoWrites();
});

test('a cancelled or timed out model request exposes no draft and makes zero writes', async () => {
  for (const timeout of [false, true]) {
    const controller = new AbortController();
    let begin!: () => void;
    const started = new Promise<void>(resolve => { begin = resolve; });
    let finish!: (result: Awaited<ReturnType<CaptureExtractor['extract']>>) => void;
    const pending = new Promise<Awaited<ReturnType<CaptureExtractor['extract']>>>(resolve => { finish = resolve; });
    const f = setup({
      assistantCapture: {
        aiMode: 'synthetic-sdk-test',
        async extract() { begin(); return await pending; },
      },
    });
    const call = f.send('preview', input, { signal: controller.signal });
    await started;
    controller.abort(new DOMException('synthetic boundary', timeout ? 'TimeoutError' : 'AbortError'));
    const result = await call;
    assert.equal(result.status, timeout ? 503 : 499);
    assert.equal(result.body.error.code, timeout ? 'CAPTURE_PREVIEW_TIMEOUT' : 'CAPTURE_PREVIEW_CANCELLED');
    assert.equal(result.body.preview, undefined);
    finish({ adapter: 'ai-sdk-synthetic-test-v1', fields: draft });
    f.assertNoWrites();
  }
});

test('malformed model output or an account change discards all preview fields', async () => {
  const malformed = setup({ assistantCapture: createArkCaptureExtractor(modelConfig, {
    mode: 'synthetic-sdk-test',
    getSecret: async () => fixtureSecret,
    fetch: async () => completion({ ...draft, ownerId: 'malicious-field', date: '2026-02-30' }),
  }) });
  const rejected = await malformed.send('preview', input);
  assert.equal(rejected.status, 503);
  assert.equal(rejected.body.error.code, 'CAPTURE_PREVIEW_UNAVAILABLE');
  assert.equal(rejected.body.preview, undefined);
  assert.doesNotMatch(JSON.stringify(rejected.body), /malicious-field|fixture-secret/);
  malformed.assertNoWrites();

  const switched = setup({ assistantCapture: {
    aiMode: 'synthetic-sdk-test',
    async extract() {
      switched.setPrincipal({ userId: 'other', email: 'other@example.invalid' });
      return { fields: draft, adapter: 'ai-sdk-synthetic-test-v1' };
    },
  } });
  const blocked = await switched.send('preview', input);
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.preview, undefined);
  switched.assertNoWrites();
});
