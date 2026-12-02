import test from 'node:test';
import assert from 'node:assert/strict';
import { createPersonalPlatformHandler } from '../src/personal-candidate/runtime-http.ts';
import type { PersonalConfig } from '../src/personal-candidate/config.ts';
import type { CaptureExtractor } from '../src/platform/capture.ts';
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
  assistantCapture?: CaptureExtractor;
  allowedTypes?: PersonalConfig['allowedTypes'];
  storageVerified?: boolean;
} = {}) {
  const repository = new MemoryPort();
  let principal: { userId: string; email: string } | null = { userId: config.ownerId, email: config.ownerEmail };
  let writeChecks = 0;
  const handle = createPersonalPlatformHandler({
    repository,
    config: { ...config, allowedTypes: options.allowedTypes ?? config.allowedTypes },
    storageVerified: options.storageVerified ?? true,
    assistantCapture: options.assistantCapture,
    sessions: { read: async () => principal },
    assertWritable: async () => { writeChecks++; throw new Error('preview must not access the writer'); },
  });
  return {
    setPrincipal(value: typeof principal) { principal = value; },
    async send(path: string, body?: unknown, init: { headers?: HeadersInit; signal?: AbortSignal } = {}) {
      const headers = new Headers({
        host: new URL(config.baseURL).host,
        origin: config.baseURL,
        'content-type': 'application/json',
      });
      new Headers(init.headers).forEach((value, key) => headers.set(key, value));
      const response = await handle(new Request(config.baseURL + '/api/platform/personal/assistant/' + path, {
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
