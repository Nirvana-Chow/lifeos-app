import assert from 'node:assert/strict';
import test from 'node:test';
import {SyntheticDiaryImport, type AuthorizeDiary, type DiaryReceipt} from '../src/import-preview/historical-diary.ts';
import {createPersonalPlatformHandler} from '../src/personal-candidate/runtime-http.ts';
import type {Transaction} from '../src/platform/contracts.ts';
import {batch, scope, source} from './helpers/historical-diary-fixture.ts';
import {journalQualificationStore} from './helpers/historical-diary-postgres.ts';
import {MemoryPort} from './helpers/platform.ts';

class JournalFixture extends MemoryPort {
  override transaction<T>(owner: string, key: string, run: (tx: Transaction) => Promise<T>) {
    return super.transaction(owner, key, tx => run({...tx, lockRecordIdentity: async () => {}}));
  }
}

test('same historical diary command verifies the immutable imported revision after a normal edit', async () => {
  const repository = new JournalFixture();
  const origin = 'https://diary-fixture.example.test';
  const email = 'diary-owner@example.test';
  const root = '/api/platform/personal';
  const config = {...scope, baseURL: origin, ownerEmail: email, databaseName: 'lifeos_platform_test_local',
    allowedTypes: ['journal'], approval: 'personal-manual-v1'} as const;
  let identity: 'owner' | 'foreign' | 'anonymous' = 'owner';
  let permitted = true;
  let afterHistory: (() => void) | undefined;
  let afterCurrentRead: (() => void) | undefined;
  const handler = createPersonalPlatformHandler({
    repository, config, storageVerified: true,
    sessions: {read: async () => identity === 'anonymous' ? null : identity === 'owner' ?
      {userId: scope.ownerId, email} : {userId: 'synthetic-foreign', email: 'foreign@example.test'}},
    assertWritable: async () => {if (!permitted) throw Error('DIARY_WRITE_CLOSED');},
  });
  const fetcher: typeof fetch = async (input, init) => {
    const path = String(input);
    const headers = new Headers(init?.headers);
    headers.set('host', new URL(origin).host);
    const response = await handler(new Request(origin + path, {...init, headers}));
    if (path.endsWith('/history')) afterHistory?.();
    else if (path.startsWith(root + '/journal/')) afterCurrentRead?.();
    return response;
  };
  const readJournal = async (id: string) => {
    const response = await fetcher(root + '/journal/' + id);
    if (response.status === 404) return null;
    assert.equal(response.status, 200);
    return (await response.json()).entry;
  };
  const authorize: AuthorizeDiary = async (binding, authority, action) => {
    assert.deepEqual(binding, scope);
    assert.equal(authority.namespace, 'fixture-only');
    const response = await fetcher(root + '/status');
    if (!response.ok) throw Error('DIARY_SESSION_DENIED');
    const status = await response.json();
    assert.equal(status.ownerId, binding.ownerId);
    assert.equal(status.spaceId, binding.spaceId);
    if (action === 'apply' && !status.writable) throw Error('DIARY_WRITE_CLOSED');
  };
  const key = 'diary-original-receipt';
  const importWith = (faults?: {loseResponse: boolean}) =>
    new SyntheticDiaryImport(journalQualificationStore(repository, scope, {read: readJournal, fetcher}, key, faults), authorize);
  const first = source('recovery');
  const input = batch(first);
  const preview = await importWith().preview(scope, input);
  const id = preview.items[0].id;
  const command = {key, planDigest: preview.planDigest, selected: [id]};
  await assert.rejects(importWith({loseResponse: true}).apply(scope, input, command), /DIARY_FIXTURE_RESPONSE_LOST/);
  const entry = await readJournal(id);
  assert.equal(entry.revision, 1);
  const originalReceipt = ([...repository.receipts.values()][0].result as {historicalDiaryReceipt?: DiaryReceipt}).historicalDiaryReceipt;
  assert.ok(originalReceipt);
  const edits = {title: 'Edited synthetic diary', text: 'Updated body', occurredOn: '2004-03-01'};
  const edited = await fetcher(root + '/journal/' + id, {
    method: 'PATCH', headers: {origin, 'content-type': 'application/json', 'idempotency-key': 'diary-ordinary-edit'},
    body: JSON.stringify({spaceId: scope.spaceId, confirmed: true, expectedRevision: 1, fields: edits}),
  });
  assert.equal(edited.status, 200);
  const current = await readJournal(id);
  assert.equal(current.revision, 2);
  assert.equal(current.draft.text, edits.text);
  const writeCounts = () => [repository.rows.size, repository.historyRows.length, repository.receipts.size, repository.events.length];
  const before = writeCounts();
  permitted = false;
  const proof = await importWith().reconcile(scope, input, command);
  assert.deepEqual(proof, {state: 'verified', receipt: originalReceipt});
  permitted = true;
  assert.deepEqual(await importWith().apply(scope, input, command), {
    replayed: true, writesPerformed: 0, receipt: originalReceipt,
  });
  assert.deepEqual(await readJournal(id), current);
  assert.deepEqual(writeCounts(), before);

  await assert.rejects(importWith().reconcile(scope, batch(source('recovery','v2')), command), /DIARY_COMMAND_CONFLICT/);
  await assert.rejects(importWith().reconcile(scope, input, {...command, planDigest: 'b'.repeat(64)}), /DIARY_COMMAND_CONFLICT/);
  await assert.rejects(importWith().reconcile({...scope, spaceId: 'other-space'}, input, command));
  identity = 'foreign';
  await assert.rejects(importWith().reconcile(scope, input, command), /DIARY_SESSION_DENIED/);
  identity = 'owner';
  afterHistory = () => {identity = 'anonymous';};
  await assert.rejects(importWith().reconcile(scope, input, command), /登录|DIARY_SESSION_DENIED/);
  identity = 'owner';
  afterHistory = () => {afterCurrentRead = () => {identity = 'anonymous';};};
  await assert.rejects(importWith().reconcile(scope, input, command), /DIARY_SESSION_DENIED/);
  afterCurrentRead = undefined;
  afterHistory = undefined;
  identity = 'owner';

  const stored = repository.rows.get(id)!;
  afterHistory = () => {repository.rows.delete(id);};
  await assert.rejects(importWith().reconcile(scope, input, command), /DIARY_NATIVE_IDENTITY_CONFLICT/);
  afterHistory = undefined;
  repository.rows.delete(id);
  await assert.rejects(importWith().reconcile(scope, input, command), /日记暂时无法读取/);
  repository.rows.set(id, {...stored, source: {...stored.source, id: '10000000-0000-4000-a000-000000000001'}});
  await assert.rejects(importWith().reconcile(scope, input, command), /日记暂时无法读取/);
  repository.rows.set(id, stored);
  repository.historyRows = repository.historyRows.filter(row => row.revision !== 1);
  await assert.rejects(importWith().reconcile(scope, input, command), /日记暂时无法读取/);
});
