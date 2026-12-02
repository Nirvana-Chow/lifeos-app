import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import type {SqlPool} from '../src/platform/postgres.ts';

test('OPT-IN isolated PostgreSQL 17.11 qualifies native recipe selections and the dedicated Agent fence', {
  skip: process.env.RUN_RECIPE_SELECTION_PG !== '1' && 'Requires a new disposable loopback PostgreSQL 17.11 fixture',
  timeout: 60_000,
}, async () => {
  const fixtureId = process.env.LIFEOS_RECIPE_SELECTION_PG_FIXTURE_ID ?? '';
  const port = Number(process.env.LIFEOS_RECIPE_SELECTION_PG_PORT);
  const dockerDataDirectory = '/var/lib/postgresql/data';
  const dataDirectory = process.env.LIFEOS_RECIPE_SELECTION_PG_DATA_DIRECTORY ?? dockerDataDirectory;
  const localFixture = dataDirectory !== dockerDataDirectory;
  if (localFixture) assert.match(dataDirectory, /^\/private\/tmp\/lifeos-recipe-pg17\.[A-Za-z0-9]{8}\/data$/);
  assert.equal(process.env.LIFEOS_RECIPE_SELECTION_PG_APPROVAL, 'approved-isolated-recipe-selection-17.11');
  assert.match(fixtureId, /^lifeos-recipe-pg-[a-f0-9]{32}$/);
  assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535);
  assert.ok(process.execArgv.includes('--test-isolation=none'));

  const {Pool} = await import('pg');
  const {betterAuth} = await import('better-auth');
  const {apiKey, defaultKeyHasher} = await import('@better-auth/api-key');
  const {createAgentHandler} = await import('../src/agent-api/http.ts');
  const {agentOperationAvailable, readCurrentAgentGrant} = await import('../src/agent-api/runtime.ts');
  const {recipeSelectionFenceReady} = await import('../src/cooking/recipe-selection-permission.ts');
  const {createPersonalPlatformHandler, requirePersonalBusinessWrite} = await import('../src/personal-candidate/runtime-http.ts');
  const {PostgresPlatformRepository, verifyRestrictedPool} = await import('../src/platform/postgres.ts');
  const {DraftService} = await import('../src/platform/service.ts');
  const {RecordWindowService} = await import('../src/platform/window-service.ts');

  const database = 'lifeos_platform_test_local';
  const runtimeRole = 'lifeos_platform_candidate_runtime';
  const verifierRole = 'lifeos_agent_verifier';
  const issuerRole = 'lifeos_agent_issuer';
  const options = {host: '127.0.0.1', database, port, max: 2, connectionTimeoutMillis: 3000, statement_timeout: 5000};
  const roles = {
    [runtimeRole]: 'synthetic-recipe-runtime-never-live',
    [verifierRole]: 'synthetic-recipe-verifier-never-live',
    [issuerRole]: 'synthetic-recipe-issuer-never-live',
  };
  const admin = new Pool({...options, user: 'postgres', password: 'synthetic-recipe-admin-never-live'});
  const runtime = new Pool({...options, user: runtimeRole, password: roles[runtimeRole]});
  const verifier = new Pool({...options, user: verifierRole, password: roles[verifierRole],
    options: '-c search_path=lifeos_agent,pg_catalog'});
  const ownerId = 'recipe-pg-synthetic-owner';
  const foreignOwner = 'recipe-pg-synthetic-foreign';
  const spaceId = 'recipe-pg-synthetic-space';
  const foreignSpace = 'recipe-pg-other-space';
  const ownerEmail = ownerId + '@example.test';
  const baseURL = 'https://recipe-pg.example.test';
  const host = new URL(baseURL).host;
  const recipeId = '535b8bd183a1277c';
  const nativePath = '/api/platform/personal/cooking/recipes';
  const agentPath = '/api/platform/agent';
  const collectionPath = agentPath + '/v1/recipe-selections';
  const config = {ownerId, ownerEmail, spaceId, databaseName: database, allowedTypes: ['todo', 'journal'],
    cookingEnabled: true, recipeSelectionEnabled: true, businessWriteMode: 'owner-managed',
    approval: 'personal-manual-v1', baseURL} as const;
  const modules = {organization: false, classification: false, recipeSelection: true} as const;
  const sql = (file: string) => readFileSync(new URL('../db/' + file, import.meta.url), 'utf8');

  try {
    // cluster_name is a postmaster setting supplied by the disposable runner,
    // not a session value set by this test. Do not bootstrap an existing target.
    const {rows} = await admin.query(`SELECT current_database() AS database, current_user AS role,
      current_setting('server_version_num')::int AS version, current_setting('cluster_name') AS fixture,
      current_setting('data_directory') AS data_directory, inet_server_port() AS server_port,
      to_regnamespace('lifeos_platform')::text AS platform, to_regnamespace('lifeos_agent')::text AS agent,
      (SELECT count(*)::int FROM pg_roles WHERE rolname=ANY($1::text[])) AS fixture_roles`, [Object.keys(roles)]);
    assert.deepEqual(rows, [{database, role: 'postgres', version: 170011, fixture: fixtureId,
      data_directory: dataDirectory, server_port: localFixture ? port : 5432, platform: null, agent: null, fixture_roles: 0}]);
    for (const [role, password] of Object.entries(roles)) {
      await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'
        NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS NOREPLICATION`);
    }
    const bootstrap = await admin.connect();
    try {
      await bootstrap.query("REVOKE CREATE ON SCHEMA public FROM PUBLIC; SET lifeos.calendar_migration_approved='1'; SET lifeos.chat_migration_approved='1'");
      for (const migration of ['0001_platform_candidate.sql', '0002_platform_inbox.sql', '0003_ai_settings.proposed.sql',
        '0004_calendar.proposed.sql', '0005_ai_chat.proposed.sql']) await bootstrap.query(sql(migration));
      await bootstrap.query(`ALTER TABLE lifeos_platform.platform_session ADD COLUMN "mfaVerified" boolean NOT NULL DEFAULT false;
        SET lifeos.agent_migration_approved='1'; SET lifeos.agent_expected_database='lifeos_platform_test_local'`);
      await bootstrap.query(sql('0006_agent_api.proposed.sql'));
      await assert.rejects(bootstrap.query(sql('0029_recipe_selection_agent_grants.proposed.sql')), /Explicit recipe selection target approval/);
      await bootstrap.query('ROLLBACK');
    } finally {
      bootstrap.release();
    }
    await verifyRestrictedPool(runtime as SqlPool);
    assert.equal(await recipeSelectionFenceReady(runtime), false);
    await assert.rejects(runtime.query('SELECT id FROM lifeos_agent.apikey'), {code: '42501'});
    for (const id of [ownerId, foreignOwner]) {
      await admin.query('INSERT INTO lifeos_platform.platform_user(id,name,email) VALUES($1,$1,$2)', [id, id + '@example.test']);
    }

    const repository = new PostgresPlatformRepository(runtime as SqlPool, true, true, modules, false, true);
    const native = (enabled = true) => createPersonalPlatformHandler({
      config: enabled ? config : {...config, recipeSelectionEnabled: undefined}, repository, storageVerified: true,
      sessions: {read: async () => ({userId: ownerId, email: ownerEmail})},
      assertWritable: async () => requirePersonalBusinessWrite(config, ''),
    });
    const nativeGet = (path: string, enabled = true) => native(enabled)(new Request(baseURL + path, {headers: {host}}));
    const nativePut = (id: string, selected: boolean, expectedRevision: number | null, key = randomUUID(),
      binding = {expectedOwnerId: ownerId, expectedSpaceId: spaceId}) =>
      native()(new Request(baseURL + nativePath + '/' + id, {
        method: 'PUT', headers: {host, origin: baseURL, 'content-type': 'application/json', 'idempotency-key': key},
        body: JSON.stringify({...binding, selected, expectedRevision}),
      }));
    assert.equal((await nativeGet(nativePath, false)).status, 404);
    const item = nativePath + '/' + recipeId;
    assert.equal((await nativeGet(item)).status, 200);
    assert.equal((await (await nativeGet(item)).json()).entry, null);
    const rejectedBinding = await nativePut(recipeId, true, null, randomUUID(),
      {expectedOwnerId: ownerId, expectedSpaceId: foreignSpace});
    assert.equal(rejectedBinding.status, 403);
    assert.equal((await nativePut(recipeId, true, null, randomUUID(),
      {expectedOwnerId: foreignOwner, expectedSpaceId: spaceId})).status, 403);
    assert.equal((await (await nativeGet(item)).json()).entry, null);

    const keys = [randomUUID(), randomUUID()];
    const results = await Promise.all(keys.map(key => nativePut(recipeId, true, null, key)));
    assert.deepEqual(results.map(response => response.status).sort(), [201, 409]);
    const winner = results.findIndex(response => response.status === 201);
    const createKey = keys[winner]!;
    const first = results[winner]!;
    const firstBody = await first.json();
    const initial = firstBody.entry;
    assert.equal(initial.recipe.id, recipeId);
    assert.equal(initial.recipe.version, '4518408');
    assert.equal(initial.revision, 1);
    assert.deepEqual((await (await nativeGet(item)).json()).entry, initial);
    const replay = await nativePut(recipeId, true, null, createKey);
    assert.equal(replay.status, 200);
    assert.deepEqual(await replay.json(), {entry: initial, duplicate: true});
    assert.equal((await nativePut(recipeId, false, 1, createKey)).status, 409);

    const removal = await nativePut(recipeId, false, 1);
    assert.equal(removal.status, 200);
    const removed = (await removal.json()).entry;
    assert.equal(removed.revision, 2);
    assert.equal(removed.selected, false);
    assert.equal((await nativePut(recipeId, true, 1)).status, 409);
    const restored = await nativePut(recipeId, true, 2);
    assert.equal(restored.status, 200);
    const current = (await restored.json()).entry;
    assert.deepEqual(current, {...initial, revision: 3, updatedAt: current.updatedAt});
    assert.deepEqual((await (await nativeGet(item)).json()).entry, current);
    assert.deepEqual((await (await nativeGet(item + '/history')).json()).items, [current, removed, initial]);
    assert.deepEqual((await (await nativeGet(nativePath)).json()).items, [current]);
    assert.equal((await (await nativeGet('/api/platform/personal/cooking/snapshot')).json()).total, 0);
    assert.equal(await repository.get(foreignOwner, 'inbox', initial.id), null);
    assert.deepEqual(await repository.readRecipeSelectionSnapshot(ownerId, foreignSpace), []);
    assert.equal((await runtime.query('SELECT count(*)::int AS total FROM lifeos_platform.platform_record')).rows[0].total, 0);

    const legacy = new DraftService(repository);
    const windows = new RecordWindowService(repository);
    assert.deepEqual(await legacy.list(ownerId, 'inbox'), []);
    await assert.rejects(legacy.get(ownerId, 'inbox', initial.id), {status: 404});
    await assert.rejects(legacy.history(ownerId, 'inbox', initial.id), {status: 404});
    await assert.rejects(legacy.mutate(ownerId, 'inbox', initial.id,
      {title: 'Synthetic generic mutation', expectedRevision: 3}, randomUUID()), {status: 404});
    assert.deepEqual(await legacy.exportSnapshot(ownerId), {entries: [], history: []});
    for (const [mode, query] of [
      ['search', 'q=西班牙番茄冷汤&includeSynthetic=true'],
      ['timeline', 'axis=changed&includeSynthetic=true'],
    ] as const) {
      const page = await windows.page(ownerId, mode, new URLSearchParams(query));
      assert.ok(page.page.scanned > 0, 'the legacy window must encounter the saved recipe row');
      assert.deepEqual(page.items, []);
    }

    async function seed(actions: string[], binding = {ownerId, spaceId}) {
      const id = randomUUID();
      const token = 'synthetic-recipe-credential-' + randomUUID();
      await admin.query(`INSERT INTO lifeos_agent.apikey(id,"configId","referenceId",key,enabled,"createdAt","updatedAt","expiresAt",metadata,permissions)
        VALUES($1,'default',$2,$3,true,clock_timestamp(),clock_timestamp(),clock_timestamp()+interval '1 hour',$4,$5)`,
      [id, binding.ownerId, await defaultKeyHasher(token),
        JSON.stringify({spaceId: binding.spaceId, recipeSelectionAccess: 'recipe-selection-v1'}),
        JSON.stringify({'recipe-selection': actions})]);
      return {id, token};
    }

    const reader = await seed(['read']);
    const writer = await seed(['read', 'write']);
    const otherSpace = await seed(['read', 'write'], {ownerId, spaceId: foreignSpace});
    const otherOwner = await seed(['read', 'write'], {ownerId: foreignOwner, spaceId});
    const auth = betterAuth({baseURL, secret: 'synthetic-recipe-agent-test-secret-never-live',
      database: verifier, logger: {disabled: true}, telemetry: {enabled: false},
      plugins: [apiKey({enableSessionForAPIKeys: false, enableMetadata: true, startingCharactersConfig: {shouldStore: false}})]});
    const readGrant = (id: string) => readCurrentAgentGrant(verifier, id, undefined, false, false, false, true);
    const agent = (enabled = true) => {
      const selectedConfig = enabled ? config : {...config, recipeSelectionEnabled: undefined};
      return createAgentHandler({config: selectedConfig, repository, modules, enabled: true, fenceWrites: true,
        mountPath: agentPath, recipeSelectionReady: () => recipeSelectionFenceReady(runtime),
        operationAvailable: id => agentOperationAvailable(id, selectedConfig, true, modules),
        assertWritable: async () => requirePersonalBusinessWrite(selectedConfig, ''),
        readCurrentGrant: readGrant,
        verify: async token => {
          const response = await auth.api.verifyApiKey({body: {key: token}});
          return response.valid && response.key ? readGrant(response.key.id) : null;
        }});
    };
    const sendAgent = (token: string, path: string, method = 'GET', body?: object, key = randomUUID(), enabled = true) =>
      agent(enabled)(new Request(baseURL + path, {method, headers: {host, origin: baseURL, authorization: 'Bearer ' + token,
        'content-type': 'application/json', 'idempotency-key': key}, ...(body ? {body: JSON.stringify(body)} : {})}));
    const discover = async (token: string) => {
      const response = await sendAgent(token, agentPath + '/v2/capabilities');
      assert.equal(response.status, 200);
      return (await response.json()).operations.map((operation: {id: string}) => operation.id).sort();
    };

    assert.deepEqual(await discover(writer.token), ['discoverV2']);
    assert.equal((await sendAgent(writer.token, collectionPath)).status, 503);
    const migration = await admin.connect();
    try {
      await migration.query("SET lifeos.agent_expected_database='lifeos_platform_test_local'; SET lifeos.recipe_selection_agent_migration_approved='1'");
      await migration.query(sql('0029_recipe_selection_agent_grants.proposed.sql'));
    } finally {
      migration.release();
    }
    assert.equal(await recipeSelectionFenceReady(runtime), true);
    assert.equal(await recipeSelectionFenceReady(verifier), false);
    const inactive = await sendAgent(writer.token, collectionPath, 'GET', undefined, randomUUID(), false);
    assert.equal(inactive.status, 404);
    assert.deepEqual(await discover(reader.token), ['discoverV2', 'getRecipeSelection', 'getRecipeSelectionHistory', 'snapshotRecipeSelections']);
    assert.deepEqual(await discover(writer.token), ['discoverV2', 'getRecipeSelection', 'getRecipeSelectionHistory',
      'removeRecipeSelection', 'saveRecipeSelection', 'snapshotRecipeSelections']);
    assert.equal((await sendAgent(otherSpace.token, collectionPath)).status, 403);
    assert.equal((await sendAgent(otherOwner.token, collectionPath)).status, 403);
    assert.equal((await sendAgent(reader.token, collectionPath + '/' + recipeId, 'PATCH',
      {confirmed: true, expectedRevision: 3})).status, 403);
    const list = await sendAgent(reader.token, collectionPath);
    assert.equal(list.status, 200);
    assert.deepEqual((await list.json()).items, [current]);
    const lockClient = await runtime.connect();
    try {
      await lockClient.query('BEGIN');
      const change = ['recipe-selection:read', 'recipe-selection:write'];
      const lock = async (id: string, expectedOwner: string, expectedSpace: string, scopes: string[], op: string) =>
        (await lockClient.query('SELECT lifeos_agent.assert_recipe_selection_grant($1,$2,$3,$4::text[],$5) AS allowed',
          [id, expectedOwner, expectedSpace, scopes, op])).rows[0].allowed;
      assert.equal(await lock(reader.id, ownerId, spaceId, change, 'saveRecipeSelection'), false);
      assert.equal(await lock(writer.id, foreignOwner, spaceId, change, 'saveRecipeSelection'), false);
      assert.equal(await lock(writer.id, ownerId, foreignSpace, change, 'saveRecipeSelection'), false);
      assert.equal(await lock(writer.id, ownerId, spaceId, change, 'updateTodo'), false);
      assert.equal(await lock(writer.id, ownerId, spaceId, change, 'saveRecipeSelection'), true);
      const revoke = await admin.connect();
      try {
        await revoke.query('BEGIN');
        await revoke.query("SET LOCAL lock_timeout='200ms'");
        await assert.rejects(revoke.query('UPDATE lifeos_agent.apikey SET enabled=false WHERE id=$1', [writer.id]), {code: '55P03'});
      } finally {
        await revoke.query('ROLLBACK');
        revoke.release();
      }
    } finally {
      await lockClient.query('ROLLBACK');
      lockClient.release();
    }

    const agentItem = collectionPath + '/' + recipeId;
    const removeKey = randomUUID();
    const agentRemove = () => sendAgent(writer.token, agentItem + '/remove', 'POST', {confirmed: true, expectedRevision: 3}, removeKey);
    const changed = await agentRemove();
    assert.equal(changed.status, 200);
    const removedByAgent = (await changed.json()).entry;
    assert.equal(removedByAgent.revision, 4);
    assert.equal(removedByAgent.selected, false);
    assert.deepEqual((await (await nativeGet(item)).json()).entry, removedByAgent);
    const agentReplay = await agentRemove();
    assert.deepEqual(await agentReplay.json(), {entry: removedByAgent, duplicate: true});

    await admin.query('UPDATE lifeos_agent.apikey SET enabled=false WHERE id=$1', [writer.id]);
    assert.equal((await agentRemove()).status, 401);
    const history = await sendAgent(reader.token, agentItem + '/history');
    assert.equal(history.status, 200);
    assert.deepEqual((await history.json()).items, [removedByAgent, current, removed, initial]);
    assert.deepEqual((await (await nativeGet(nativePath)).json()).items, [removedByAgent]);
  } finally {
    await Promise.all([admin.end(), runtime.end(), verifier.end()]);
  }
});
