import assert from 'node:assert/strict';
import test from 'node:test';
import {Client, StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {createAgentHandler} from '../src/agent-api/http.ts';
import {createMcpHttpHandler} from '../src/mcp-http/handler.ts';
import type {HttpOperationResult} from '../src/mcp-http/business-client.ts';
import {validateCaptureConfirmation, type CaptureFields} from '../src/platform/capture.ts';
import {createPlatformHandler} from '../src/platform/http.ts';
import {MemoryPort} from './helpers/platform.ts';

// LO-AGENT-001 / LO-AI-001 / LO-CAPTURE-001. This fixture supplies the
// owner session and scoped grant independently, as a rehearsal of the hosting boundary.
const owner = {id: 'synthetic-web-agent-owner', email: 'fixture@example.invalid'};
const spaceId = 'synthetic-web-agent-space';
const website = 'http://127.0.0.1:3190';
const businessOrigin = 'https://web-agent.example.invalid';
const credential = 'synthetic-web-agent-todo-grant';
const input = {
  text: '【虚构示例】明天整理读书笔记。',
  kind: 'todo', timeZone: 'Asia/Shanghai', adapter: 'synthetic-fixture',
} as const;

async function fixture() {
  const repository = new MemoryPort();
  const binding = {grantId: 'synthetic-web-agent-grant', ownerId: owner.id, spaceId};
  let scopes: readonly ('todo:read' | 'todo:write')[] = ['todo:read', 'todo:write'];
  const currentGrant = () => ({...binding, scopes});
  const transact = repository.transaction.bind(repository);
  repository.transaction = (ownerId, key, run) => transact(ownerId, key, tx => run({
    ...tx,
    lockRecordIdentity: async () => {},
    lockAgentGrant: async (candidate, requiredScopes) => candidate.grantId === binding.grantId &&
      candidate.ownerId === binding.ownerId && candidate.spaceId === binding.spaceId &&
      requiredScopes.every(scope => scopes.some(current => current === scope)),
  }));

  const capture = createPlatformHandler({repository, owner, baseURL: website,
    sessions: {read: async () => ({userId: owner.id, email: owner.email})},
    now: () => new Date('2026-12-01T16:30:00Z'),
  });
  const agent = createAgentHandler({enabled: true, mountPath: '/api/platform/agent', fenceWrites: true, repository,
    config: {ownerId: owner.id, ownerEmail: owner.email, spaceId, databaseName: 'fixture', approval: 'personal-manual-v1', allowedTypes: ['todo'], baseURL: businessOrigin},
    verify: async key => key === credential ? currentGrant() : null,
    readCurrentGrant: async id => id === binding.grantId ? currentGrant() : null,
    operationAvailable: id => id === 'createTodo' || id === 'getTodo',
    assertWritable: async () => {},
  });

  const commands: {method: string; path: string; key: string | null; body: string | null}[] = [];
  let dropCreateResponse = false, failReadback = false;
  const mcp = createMcpHttpHandler({enabled: true, origin: businessOrigin, dispatch: async request => {
    const path = new URL(request.url).pathname;
    if (/\/v1\/todos(?:\/[^/]+)?$/.test(path)) commands.push({method: request.method, path,
      key: request.headers.get('idempotency-key'), body: request.method === 'POST' ? await request.clone().text() : null,
    });
    if (failReadback && request.method === 'GET' && path.startsWith('/api/platform/agent/v1/todos/')) {
      return Response.json({error: 'READ_UNAVAILABLE'}, {status: 503});
    }
    const response = await agent(request);
    if (dropCreateResponse && request.method === 'POST') {
      dropCreateResponse = false;
      await response.body?.cancel();
      throw Error('Synthetic lost create response');
    }
    return response;
  }});
  const transport = new StreamableHTTPClientTransport(new URL(businessOrigin + '/api/platform/mcp'), {
    requestInit: {headers: {authorization: 'Bearer ' + credential}},
    fetch: async (url, init) => {
      const request = new Request(url, init);
      request.headers.set('host', new URL(request.url).host);
      return mcp(request);
    },
  });
  const client = new Client({name: 'synthetic-web-agent-capture', version: '1'}, {versionNegotiation: {mode: {pin: '2026-07-28'}}});
  try {
    await client.connect(transport);
  } catch (error) {
    await client.close();
    throw error;
  }

  return {
    repository, commands, client,
    removeWrite: () => { scopes = ['todo:read']; },
    dropCreateResponse: () => { dropCreateResponse = true; },
    setReadbackFailure: (failed: boolean) => { failReadback = failed; },
    async preview(): Promise<CaptureFields> {
      const response = await capture(new Request(website + '/api/platform/capture/preview', {
        method: 'POST', headers: {host: new URL(website).host, origin: website, 'content-type': 'application/json'},
        body: JSON.stringify(input),
      }));
      assert.equal(response.status, 200);
      const {preview} = await response.json();
      assert.equal(preview.adapter, 'synthetic-fixture-v1');
      assert.equal(preview.model.configured, false);
      return preview.fields;
    },
    async call(operationId: 'createTodo' | 'getTodo', args: Record<string, unknown>) {
      const response = await client.callTool({name: 'lifeos_call', arguments: {operationId, arguments: args}});
      assert.ok(response.structuredContent);
      return response.structuredContent as HttpOperationResult;
    },
  };
}

function confirmedCommand(fields: CaptureFields, confirmed: boolean) {
  const {original: {acceptedFields}} = validateCaptureConfirmation({...input, fields, confirmed, singleItem: true, syntheticOnly: true});
  return Object.freeze({idempotencyKey: 'synthetic-web-agent-confirmed-todo', fields: Object.freeze({
    title: acceptedFields.title, notes: acceptedFields.body, dueOn: acceptedFields.date, status: 'open',
  })});
}

test('Capture rehearsal saves only the confirmed edit through discovered MCP and independently reads the same todo', async t => {
  const f = await fixture();
  t.after(() => f.client.close());
  const preview = await f.preview();
  assert.deepEqual(preview, {title: '整理读书笔记', body: '明天整理读书笔记。', date: '2026-12-03'});
  assert.throws(() => confirmedCommand(preview, false), {code: 'INVALID_CAPTURE'});
  assert.equal(f.repository.receipts.size, 0);
  assert.equal(f.commands.length, 0);

  const discovery = await f.client.callTool({name: 'lifeos_discover', arguments: {operationId: 'createTodo'}});
  assert.equal(discovery.isError, false);
  const catalog = discovery.structuredContent as {operation?: {id: string}} | undefined;
  assert.equal(catalog?.operation?.id, 'createTodo');
  const command = confirmedCommand({...preview, title: '人工核对后的待办', body: '只整理虚构示例中的一册笔记。', date: null}, true);
  const saved = await f.call('createTodo', command);
  assert.equal(saved.verification?.state, 'VERIFIED');
  const entry = saved.data?.entry as {id: string; revision: number; fields: typeof command.fields};
  assert.equal(entry.revision, 1);
  assert.deepEqual(entry.fields, {...command.fields, personal: null});
  assert.deepEqual(saved.readback?.data, entry);
  assert.deepEqual(f.commands.map(request => [request.method, request.path, request.key]), [
    ['POST', '/api/platform/agent/v1/todos', command.idempotencyKey],
    ['GET', '/api/platform/agent/v1/todos/' + entry.id, null],
  ]);
  assert.equal(f.repository.rows.size, 1);
  assert.equal(f.repository.receipts.size, 1);
});

test('removing write scope after Capture preview denies the confirmed tool call before any mutation', async t => {
  const f = await fixture();
  t.after(() => f.client.close());
  const command = confirmedCommand(await f.preview(), true);
  f.removeWrite();
  const denied = await f.call('createTodo', command);
  assert.equal(denied.error, 'OPERATION_UNAVAILABLE');
  assert.deepEqual(f.commands, []);
  assert.equal(f.repository.rows.size, 0);
  assert.equal(f.repository.receipts.size, 0);
});

test('the currently advertised writer rejects capture provenance before any mutation', async t => {
  const f = await fixture();
  t.after(() => f.client.close());
  const command = confirmedCommand(await f.preview(), true);
  const rejected = await f.call('createTodo', {...command, source: {inputText: input.text}});
  assert.equal(rejected.status, 400);
  assert.equal(f.commands.length, 0);
  assert.equal(f.repository.rows.size, 0);
});

test('lost receipt uses the original confirmed command and a known receipt recovers by GET alone', async t => {
  const f = await fixture();
  t.after(() => f.client.close());
  const command = confirmedCommand(await f.preview(), true);
  f.dropCreateResponse();
  const unknown = await f.call('createTodo', command);
  assert.equal(unknown.outcome, 'unknown');
  assert.deepEqual(unknown.retry, {operationId: 'createTodo', idempotencyKey: command.idempotencyKey, requireSameArguments: true});
  assert.equal(f.commands.length, 1);

  f.setReadbackFailure(true);
  const recovered = await f.call('createTodo', command);
  assert.equal(recovered.data?.duplicate, true);
  assert.equal(recovered.verification?.state, 'READBACK_UNAVAILABLE');
  const entry = recovered.data?.entry as {id: string; revision: number};
  f.setReadbackFailure(false);
  const read = await f.call('getTodo', {id: entry.id});
  assert.equal(read.ok, true);
  assert.deepEqual(read.data, entry);
  assert.deepEqual(f.commands.map(request => request.method), ['POST', 'POST', 'GET', 'GET']);
  assert.deepEqual(f.commands[0], f.commands[1]);
  assert.deepEqual(f.commands[2], f.commands[3]);
  assert.equal(f.repository.rows.size, 1);
  assert.equal(f.repository.receipts.size, 1);
});
