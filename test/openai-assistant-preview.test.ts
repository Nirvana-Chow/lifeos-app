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

function harness(options: Pick<Parameters<typeof createPersonalPlatformHandler>[0], 'assistantCapture' | 'openAIAssistant'>, personalConfig: PersonalConfig = config) {
  const repository = new MemoryPort();
  let owner = true;
  let beforeOwnerRead: (() => void) | undefined;
  const handle = createPersonalPlatformHandler({
    ...options, repository, config: personalConfig, storageVerified: true,
    sessions: { read: async () => { beforeOwnerRead?.(); return owner ? { userId: config.ownerId, email: config.ownerEmail } : null; } },
    assertWritable: async () => assert.fail('Preview may not use the writer'),
  });
  return {
    revoke() { owner = false; },
    beforeOwnerRead(action: () => void) { beforeOwnerRead = action; },
    async request(path: string, body?: unknown, signal?: AbortSignal) {
      const response = await handle(new Request(baseURL + '/api/platform/personal/assistant/' + path, {
        method: body === undefined ? 'GET' : 'POST',
        signal,
        headers: { host: new URL(baseURL).host, origin: baseURL, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }));
      return { status: response.status, body: await response.json() };
    },
    assertNoWrites() {
      assert.equal(repository.reads, 0);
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
    selectConfigurationFence: async () => assert.fail('Only the bound private OpenAI runtime can attest a revision'),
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
  assert.deepEqual((await f.request('status')).body.model, { configured: false, mode: 'synthetic-sdk-test' });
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
  let revokeDuringLookup = false;
  const approvals = {
    dataScope: 'current-message-only',
    externalCallsApproved: true,
    dataTransmissionApproved: true,
    callBudgetApproved: true,
    assertCurrent: async (binding: { ownerId: string; spaceId: string }) => {
      gates++;
      assert.deepEqual(binding, { ownerId: config.ownerId, spaceId: config.spaceId });
      if (revokeDuringLookup) active.revoke();
    },
    getSecret: async () => { secretReads++; throw new Error('no fixture for enabled live requests'); },
  } as const;
  const withoutWitness = harness({ openAIAssistant: approvals });
  assert.deepEqual((await withoutWitness.request('status')).body.model, { configured: false, mode: null });
  assert.equal((await withoutWitness.request('preview', input)).body.error.code, 'AI_NOT_CONFIGURED');
  assert.equal(gates, 0);
  withoutWitness.assertNoWrites();

  const active = harness({ openAIAssistant: {
    ...approvals, readConfigurationFence: async () => ({ generation: 1, isCurrent: () => true }),
  } });
  assert.equal((await active.request('status')).body.model.configured, true);
  const verifiedGates = gates;
  assert.ok(verifiedGates > 0);
  revokeDuringLookup = true;
  assert.equal((await active.request('preview', input)).status, 401);
  assert.equal(gates, verifiedGates + 1);
  assert.equal(secretReads, 0);
  active.assertNoWrites();

  const closed = harness({ openAIAssistant: { ...approvals, dataTransmissionApproved: false } as never });
  assert.deepEqual((await closed.request('status')).body.model, { configured: false, mode: null });
  assert.equal((await closed.request('preview', input)).body.error.code, 'AI_NOT_CONFIGURED');
  assert.equal(gates, verifiedGates + 1);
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

const proposalInput = {
  text: '【虚构】整理桌面。明天下午三点到四点参加示例会议。随手记下窗边光线很亮。',
  kinds: ['todo', 'calendar', 'memo'],
  timeZone: 'Asia/Shanghai',
  confirmSend: true,
};
const proposalConfig: PersonalConfig = { ...config, calendarEnabled: true, allowedTypes: ['todo', 'journal', 'topic'] };
const proposalItems = [
  { kind: 'todo', ...draft },
  { kind: 'calendar', title: '示例会议', body: '', schedule: {
    kind: 'timed', startAt: '2026-12-03T15:00:00+08:00', endAt: '2026-12-03T16:00:00+08:00', timeZone: 'Asia/Shanghai',
  } },
  { kind: 'memo', title: '窗边的光', body: '窗边光线很亮。', date: null },
];

test('the approved private OpenAI generation guards both preview paths and fails before stale transport', async t => {
  let generation: number | undefined = 21;
  let rotateAt: 'secret' | 'transport' | undefined;
  let credentialReads = 0;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    calls++;
    const requested = JSON.parse(JSON.parse(String(init.body)).messages[1].content);
    if (rotateAt === 'transport') generation = 24;
    return completion(requested.kinds ? { items: proposalItems } : draft);
  });
  const expectedBinding = { ownerId: config.ownerId, spaceId: config.spaceId };
  const f = harness({ openAIAssistant: {
    dataScope: 'current-message-only',
    externalCallsApproved: true,
    dataTransmissionApproved: true,
    callBudgetApproved: true,
    assertCurrent: async binding => { assert.deepEqual(binding, expectedBinding); },
    async readConfigurationFence(binding) {
      assert.deepEqual(binding, expectedBinding);
      const selected = generation;
      return selected === undefined ? undefined : { generation: selected, isCurrent: () => generation === selected };
    },
    async getSecret() {
      credentialReads++;
      if (rotateAt === 'secret') generation = 23;
      return fixtureSecret;
    },
  } }, proposalConfig);
  const first = await f.request('status');
  const revision = first.body.model.configurationRevision;
  assert.equal(typeof revision, 'string');
  assert.equal(credentialReads, 0);
  for (const body of [input, proposalInput]) {
    const result = await f.request('preview', { ...body, expectedConfigurationRevision: revision });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.configurationRevision, revision);
    assert.doesNotMatch(JSON.stringify(result.body), /fixture-token/);
  }
  generation = 22;
  const latest = await f.request('status');
  const latestRevision = latest.body.model.configurationRevision;
  assert.notEqual(latestRevision, revision);
  assert.equal(latest.body.model.mode, first.body.model.mode);
  assert.deepEqual(latest.body.proposalKinds, first.body.proposalKinds);
  const beforeRead = await f.request('preview', { ...proposalInput, expectedConfigurationRevision: revision });
  assert.equal(beforeRead.status, 409);
  assert.equal(credentialReads, 2);
  assert.equal(calls, 2);
  rotateAt = 'secret';
  const beforeSend = await f.request('preview', { ...proposalInput, expectedConfigurationRevision: latestRevision });
  assert.equal(beforeSend.status, 409, JSON.stringify(beforeSend.body));
  assert.equal(beforeSend.body.error.code, 'CAPTURE_CONFIGURATION_CHANGED');
  assert.equal(beforeSend.body.preview, undefined);
  assert.equal(credentialReads, 3);
  assert.equal(calls, 2);
  rotateAt = 'transport';
  const dispatchRevision = (await f.request('status')).body.model.configurationRevision;
  const afterSend = await f.request('preview', { ...proposalInput, expectedConfigurationRevision: dispatchRevision });
  assert.equal(afterSend.status, 409);
  assert.equal(afterSend.body.preview, undefined);
  assert.equal(calls, 3);
  generation = undefined;
  assert.equal((await f.request('status')).body.model.configurationRevision, undefined);
  const unverified = await f.request('preview', { ...input, expectedConfigurationRevision: dispatchRevision });
  assert.equal(unverified.status, 409);
  assert.equal(calls, 3);
  rotateAt = undefined;
  const noLiveWitness = await f.request('preview', input);
  assert.equal(noLiveWitness.status, 503);
  assert.equal(noLiveWitness.body.error.code, 'AI_NOT_CONFIGURED');
  assert.equal(calls, 3);
  f.assertNoWrites();
});

test('owner loss during the final private runtime check prevents sending the pending preview', async t => {
  let credentialReads = 0;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return completion(draft); });
  const f = harness({ openAIAssistant: {
    dataScope: 'current-message-only',
    externalCallsApproved: true,
    dataTransmissionApproved: true,
    callBudgetApproved: true,
    async assertCurrent() { if (credentialReads > 0) f.revoke(); },
    async readConfigurationFence() { return { generation: 91, isCurrent: () => true }; },
    async getSecret() {
      credentialReads++;
      return fixtureSecret;
    },
  } });
  const revision = (await f.request('status')).body.model.configurationRevision;
  const result = await f.request('preview', { ...input, expectedConfigurationRevision: revision });
  assert.equal(result.status, 401);
  assert.equal(credentialReads, 1);
  assert.equal(calls, 0);
  f.assertNoWrites();
});

test('the actual OpenAI transport and all successful HTTP outputs apply the synchronous fence after the last owner wait', async t => {
  let generation = 1;
  let readAfterTrigger = 0;
  let rotateAt = 0;
  let armed = false;
  let armOn: 'fence' | 'secret' | 'transport' = 'fence';
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    calls++;
    if (armOn === 'transport') armed = true;
    const requested = JSON.parse(JSON.parse(String(init.body)).messages[1].content);
    return completion(requested.kinds ? { items: proposalItems } : draft);
  });
  const f = harness({ openAIAssistant: {
    dataScope: 'current-message-only',
    externalCallsApproved: true,
    dataTransmissionApproved: true,
    callBudgetApproved: true,
    assertCurrent: async () => {},
    async readConfigurationFence() {
      const observed = generation;
      if (armOn === 'fence') armed = true;
      return { generation: observed, isCurrent: () => generation === observed };
    },
    async getSecret() {
      if (armOn === 'secret') armed = true;
      return fixtureSecret;
    },
  } }, proposalConfig);
  f.beforeOwnerRead(() => {
    if (armed && ++readAfterTrigger === rotateAt) generation++;
  });

  rotateAt = 2;
  const staleStatus = await f.request('status');
  assert.equal(staleStatus.status, 409);
  assert.equal(staleStatus.body.model, undefined);

  armOn = 'secret';
  armed = false;
  readAfterTrigger = 0;
  rotateAt = 1;
  const revision = (await f.request('status')).body.model.configurationRevision;
  const staleAtTransport = await f.request('preview', { ...proposalInput, expectedConfigurationRevision: revision });
  assert.equal(staleAtTransport.status, 409);
  assert.equal(staleAtTransport.body.preview, undefined);
  assert.equal(calls, 0);

  for (const body of [input, proposalInput]) {
    armOn = 'transport';
    armed = false;
    readAfterTrigger = 0;
    rotateAt = 3;
    const fresh = (await f.request('status')).body.model.configurationRevision;
    const staleAtReturn = await f.request('preview', { ...body, expectedConfigurationRevision: fresh });
    assert.equal(staleAtReturn.status, 409, JSON.stringify(staleAtReturn.body));
    assert.equal(staleAtReturn.body.preview, undefined);
  }
  assert.equal(calls, 2);
  f.assertNoWrites();
});

test('equal approved generations on different verified spaces cannot authorize the other space to dispatch', async t => {
  let calls = 0;
  const credentialSpaces: string[] = [];
  t.mock.method(globalThis, 'fetch', async () => { calls++; return completion(draft); });
  const approvals = {
    dataScope: 'current-message-only',
    externalCallsApproved: true,
    dataTransmissionApproved: true,
    callBudgetApproved: true,
    assertCurrent: async () => {},
    async readConfigurationFence() { return { generation: 7, isCurrent: () => true }; },
    async getSecret(binding: { spaceId: string }) { credentialSpaces.push(binding.spaceId); return fixtureSecret; },
  } as const;
  const otherSpace = { ...config, spaceId: 'fixture-other-space' };
  const a = harness({ openAIAssistant: approvals });
  const b = harness({ openAIAssistant: approvals }, otherSpace);
  const first = await a.request('status');
  const second = await b.request('status');
  const stale = await b.request('preview', { ...input, expectedConfigurationRevision: first.body.model.configurationRevision });
  assert.equal(calls, 0);
  assert.deepEqual(credentialSpaces, []);
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, 'CAPTURE_CONFIGURATION_CHANGED');
  assert.equal(stale.body.preview, undefined);
  assert.notEqual(first.body.model.configurationRevision, second.body.model.configurationRevision);
  for (const body of [input, { ...input, expectedConfigurationRevision: second.body.model.configurationRevision }]) {
    const accepted = await b.request('preview', body);
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.binding.spaceId, otherSpace.spaceId);
    assert.equal(accepted.body.configurationRevision, second.body.model.configurationRevision);
  }
  assert.deepEqual(credentialSpaces, [otherSpace.spaceId, otherSpace.spaceId]);
  assert.equal(calls, 2);
  a.assertNoWrites();
  b.assertNoWrites();
});

test('one synthetic request returns an ordered, typed, review-only set without querying or writing records', async () => {
  let calls = 0;
  const f = harness({ assistantCapture: createSyntheticOpenAIAssistantExtractor({
    getSecret: async () => fixtureSecret,
    fetch: async (_url, init) => {
      calls++;
      const request = JSON.parse(String(init?.body));
      const message = JSON.parse(request.messages[1].content);
      assert.deepEqual(message, { kinds: proposalInput.kinds, text: proposalInput.text, timeZone: proposalInput.timeZone, referenceDate: message.referenceDate });
      assert.equal(request.store, false);
      assert.equal(request.max_completion_tokens, 768);
      assert.equal(request.response_format.json_schema.strict, true);
      assert.ok(Array.isArray(request.response_format.json_schema.schema.properties.items.items.anyOf));
      assert.doesNotMatch(JSON.stringify(request.response_format.json_schema.schema), /"oneOf"|"const"/);
      assert.doesNotMatch(String(init?.body), /fixture-owner|fixture-space|fixture-token/);
      return completion({ items: [...proposalItems, { kind: 'todo', title: '核对沙盘', body: '', date: null }] });
    },
  }) }, proposalConfig);
  const status = await f.request('status');
  assert.deepEqual(status.body.allowedKinds, ['todo', 'life']);
  assert.deepEqual(status.body.proposalKinds, ['todo', 'calendar', 'memo']);
  assert.equal(calls, 0);
  const result = await f.request('preview', proposalInput);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.preview.version, 'proposal-set-v1');
  assert.equal(result.body.preview.timeZone, proposalInput.timeZone);
  assert.match(result.body.preview.referenceDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(result.body.binding, { ownerId: config.ownerId, spaceId: config.spaceId });
  assert.deepEqual(result.body.preview.items, [
    proposalItems[0],
    { ...proposalItems[1], schedule: { kind: 'timed', startAt: '2026-12-03T07:00:00.000Z', endAt: '2026-12-03T08:00:00.000Z', timeZone: 'Asia/Shanghai' } },
    proposalItems[2],
    { kind: 'todo', title: '核对沙盘', body: '', date: null },
  ]);
  assert.equal(calls, 1);
  f.assertNoWrites();
});

test('proposal request scope and consent are verified before the provider can read a credential', async () => {
  let secretReads = 0;
  const f = harness({ assistantCapture: createSyntheticOpenAIAssistantExtractor({
    getSecret: async () => { secretReads++; return fixtureSecret; },
    fetch: async () => assert.fail('request should be rejected before model use'),
  }) });
  assert.deepEqual((await f.request('status')).body.proposalKinds, ['todo']);
  for (const denied of [['todo', 'calendar'], ['memo']]) {
    assert.equal((await f.request('preview', { ...proposalInput, kinds: denied })).status, 403);
  }
  for (const body of [
    { ...proposalInput, kinds: [] }, { ...proposalInput, kinds: ['todo', 'todo'] },
    { ...proposalInput, kinds: ['life'] }, { ...proposalInput, kinds: ['todo'], kind: 'todo' },
    { ...proposalInput, kinds: ['todo'], timeZone: 'not-a-zone' },
    { ...proposalInput, kinds: ['todo'], confirmSend: false },
  ]) {
    assert.equal((await f.request('preview', body)).status, 400);
  }
  const closed = harness({}, proposalConfig);
  assert.equal((await closed.request('status')).body.proposalKinds, undefined);
  assert.equal((await closed.request('preview', proposalInput)).status, 503);
  assert.equal(secretReads, 0);
  f.assertNoWrites();
  closed.assertNoWrites();
});

test('malformed, over-limit and unsolicited proposal kinds reject the whole set', async () => {
  for (const items of [
    [proposalItems[0], proposalItems[2]],
    [{ ...proposalItems[0], date: '2026-02-30' }],
    [{ ...proposalItems[0], ownerId: 'foreign-metadata' }],
    [{ ...proposalItems[0], title: 'x'.repeat(241) }],
    Array.from({ length: 6 }, () => proposalItems[0]),
  ]) {
    const f = harness({ assistantCapture: createSyntheticOpenAIAssistantExtractor({
      getSecret: async () => fixtureSecret,
      fetch: async () => completion({ items }),
    }) }, proposalConfig);
    const result = await f.request('preview', { ...proposalInput, kinds: ['todo'] });
    assert.equal(result.status, 503);
    assert.equal(result.body.preview, undefined);
    assert.doesNotMatch(JSON.stringify(result.body), /foreign-metadata|fixture-token/);
    f.assertNoWrites();
  }
});

test('native schedule validation applies to known dates, while unknown times and empty sets stay explicit', async () => {
  const examples = [
    { items: [], status: 200 },
    { items: [{ ...proposalItems[1], schedule: null }], status: 200 },
    { items: [{ ...proposalItems[1], schedule: { kind: 'all-day', startDate: '2026-12-03', endDate: '2026-12-04' } }], status: 200 },
    { items: [{ ...proposalItems[1], schedule: { kind: 'all-day', startDate: '2026-12-03', endDate: '2026-12-03' } }], status: 503 },
    { items: [{ ...proposalItems[1], schedule: { ...proposalItems[1].schedule, startAt: '2026-12-03T15:00:00+07:00' } }], status: 503 },
  ];
  for (const { items, status } of examples) {
    const f = harness({ assistantCapture: createSyntheticOpenAIAssistantExtractor({
      getSecret: async () => fixtureSecret,
      fetch: async () => completion({ items }),
    }) }, { ...proposalConfig, allowedTypes: [] });
    assert.deepEqual((await f.request('status')).body.proposalKinds, ['calendar']);
    const result = await f.request('preview', { ...proposalInput, kinds: ['calendar'] });
    assert.equal(result.status, status, JSON.stringify(result.body));
    assert.deepEqual(result.body.preview?.items, status === 200 ? items : undefined);
    f.assertNoWrites();
  }
});

test('cancellation or loss of the current owner discards any in-flight proposal set', async () => {
  for (const revoke of [false, true]) {
    const controller = new AbortController();
    let started!: () => void;
    const sent = new Promise<void>(resolve => { started = resolve; });
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    const f = harness({ assistantCapture: createSyntheticOpenAIAssistantExtractor({
      getSecret: async () => fixtureSecret,
      fetch: async () => { started(); return pending; },
    }) }, proposalConfig);
    const request = f.request('preview', proposalInput, controller.signal);
    await sent;
    if (revoke) f.revoke();
    else controller.abort(new DOMException('synthetic cancellation', 'AbortError'));
    finish(completion({ items: proposalItems }));
    const result = await request;
    assert.equal(result.status, revoke ? 401 : 499);
    assert.equal(result.body.preview, undefined);
    f.assertNoWrites();
  }
});
