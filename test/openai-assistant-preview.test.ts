import test from 'node:test';
import assert from 'node:assert/strict';
import { createSyntheticOpenAIAssistantExtractor, openAIModel } from '../src/personal-candidate/openai-assistant.ts';
import { createPersonalPlatformHandler } from '../src/personal-candidate/runtime-http.ts';
import type { PersonalConfig } from '../src/personal-candidate/config.ts';
import { MemoryPort } from './helpers/platform.ts';

const baseURL = 'https://personal.example.invalid';
const config: PersonalConfig = {
  baseURL, ownerId: 'fixture-owner', ownerEmail: 'fixture@example.invalid', spaceId: 'fixture-space',
  databaseName: 'synthetic', approval: 'personal-manual-v1', allowedTypes: ['todo', 'journal'],
};
const input = { text: '【虚构】稍后收拾桌子。', kind: 'todo', timeZone: 'Asia/Shanghai', confirmSend: true };
const draft = { title: '收拾桌子', body: '稍后收拾桌子。', date: null };
const fixtureSecret = 'fixture-token-not-a-real-key';

function completion(fields: unknown, finish = 'stop') {
  return Response.json({
    id: 'fixture-turn', object: 'chat.completion', created: 1, model: openAIModel,
    choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(fields) }, finish_reason: finish }],
    usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
  });
}

function harness(options: Pick<Parameters<typeof createPersonalPlatformHandler>[0], 'assistantCapture' | 'openAIAssistant'>) {
  const repository = new MemoryPort();
  let owner = true;
  const handle = createPersonalPlatformHandler({
    ...options, repository, config, storageVerified: true,
    sessions: { read: async () => owner ? { userId: config.ownerId, email: config.ownerEmail } : null },
    assertWritable: async () => assert.fail('Preview may not use the writer'),
  });
  return {
    revoke() { owner = false; },
    async request(path: string, body?: unknown) {
      const response = await handle(new Request(baseURL + '/api/platform/personal/assistant/' + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { host: new URL(baseURL).host, origin: baseURL, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }));
      return { status: response.status, body: await response.json() };
    },
    assertNoWrites() {
      assert.equal(repository.rows.size, 0);
      assert.equal(repository.events.length, 0);
      assert.equal(repository.receipts.size, 0);
    },
  };
}

test('the pinned SDK emits one bounded OpenAI request containing the current entry only', async () => {
  let calls = 0;
  let secretReads = 0;
  const f = harness({ assistantCapture: createSyntheticOpenAIAssistantExtractor({
    getSecret: async () => { secretReads++; return fixtureSecret; },
    fetch: async (url, init) => {
      calls++;
      assert.equal(String(url), 'https://api.openai.com/v1/chat/completions');
      assert.equal(init?.method, 'POST');
      assert.equal(init?.redirect, 'error');
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + fixtureSecret);
      const body = JSON.parse(String(init?.body));
      assert.deepEqual(Object.keys(body).sort(), ['max_completion_tokens', 'messages', 'model', 'reasoning_effort', 'response_format', 'store']);
      assert.equal(body.store, false);
      assert.equal(body.model, 'gpt-6-luna');
      assert.equal(body.reasoning_effort, 'low');
      assert.equal(body.max_completion_tokens, 768);
      assert.equal(body.response_format.type, 'json_schema');
      assert.equal(body.response_format.json_schema.strict, true);
      assert.equal(body.response_format.json_schema.schema.additionalProperties, false);
      assert.deepEqual(body.messages.map((m: { role: string }) => m.role), ['system', 'user']);
      const message = JSON.parse(body.messages[1].content);
      assert.deepEqual(message, { kind: input.kind, text: input.text, timeZone: input.timeZone, referenceDate: message.referenceDate });
      assert.match(message.referenceDate, /^\d{4}-\d{2}-\d{2}$/);
      assert.doesNotMatch(String(init?.body), /fixture-owner|fixture-space|fixture-token/);
      return completion(draft);
    },
  }) });
  assert.equal((await f.request('status')).body.model.configured, false);
  assert.equal(secretReads, 0);
  const result = await f.request('preview', input);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.preview.adapter, 'ai-sdk-synthetic-test-v1');
  assert.deepEqual(result.body.preview.fields, draft);
  assert.doesNotMatch(JSON.stringify(result.body), /fixture-token/);
  assert.equal(calls, 1);
  assert.equal(secretReads, 1);
  f.assertNoWrites();
});

test('production requires complete private enablement and refuses changed owner before reading the credential', async () => {
  let secretReads = 0;
  let gates = 0;
  const approvals = {
    dataScope: 'current-message-only',
    externalCallsApproved: true,
    dataTransmissionApproved: true,
    callBudgetApproved: true,
    assertCurrent: async (binding: { ownerId: string; spaceId: string }) => {
      gates++;
      assert.deepEqual(binding, { ownerId: config.ownerId, spaceId: config.spaceId });
      active.revoke();
    },
    getSecret: async () => { secretReads++; throw new Error('no fixture for enabled live requests'); },
  } as const;
  const active = harness({ openAIAssistant: approvals });
  assert.equal((await active.request('status')).body.model.configured, true);
  assert.equal((await active.request('preview', input)).status, 401);
  assert.equal(gates, 1);
  assert.equal(secretReads, 0);
  active.assertNoWrites();

  const closed = harness({ openAIAssistant: { ...approvals, dataTransmissionApproved: false } as never });
  assert.deepEqual((await closed.request('status')).body.model, { configured: false, mode: null });
  assert.equal((await closed.request('preview', input)).body.error.code, 'AI_NOT_CONFIGURED');
  assert.equal(gates, 1);
  assert.equal(secretReads, 0);
  closed.assertNoWrites();
});

test('malformed, incomplete or provider errors are sanitized and never retried', async () => {
  for (const reply of [
    () => completion({ ...draft, sql: 'forged action' }),
    () => completion(draft, 'length'),
    () => Response.json({ error: { message: fixtureSecret + ' provider diagnostic' } }, { status: 429 }),
  ]) {
    let calls = 0;
    const f = harness({ assistantCapture: createSyntheticOpenAIAssistantExtractor({
      getSecret: async () => fixtureSecret,
      fetch: async () => { calls++; return reply(); },
    }) });
    const result = await f.request('preview', input);
    assert.equal(result.status, 503);
    assert.equal(result.body.error.code, 'CAPTURE_PREVIEW_UNAVAILABLE');
    assert.doesNotMatch(JSON.stringify(result.body), /forged|fixture-token|provider diagnostic/);
    assert.equal(calls, 1);
    f.assertNoWrites();
  }
});
