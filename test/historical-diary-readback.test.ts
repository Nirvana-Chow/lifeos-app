import assert from 'node:assert/strict';
import test from 'node:test';
import {SyntheticDiaryImport, type AuthorizeDiary, type DiaryReceipt} from '../src/import-preview/historical-diary.ts';
import {makePersonalCommand, PersonalMutationSession} from '../src/personal-candidate/client.ts';
import {createPersonalPlatformHandler} from '../src/personal-candidate/runtime-http.ts';
import {PersonalService} from '../src/personal-candidate/service.ts';
import {readJournalOriginal} from '../src/personal-journal/history.ts';
import {loadPersonalSearch} from '../src/personal-search/client.ts';
import type {Transaction} from '../src/platform/contracts.ts';
import {batch, scope, source} from './helpers/historical-diary-fixture.ts';
import {journalQualificationStore} from './helpers/historical-diary-postgres.ts';
import {MemoryPort} from './helpers/platform.ts';

class JournalFixture extends MemoryPort {
  override readCurrentSnapshot = async (owner: string) =>
    structuredClone([...this.rows.values()].filter(row => row.ownerId === owner));

  override transaction<T>(owner: string, key: string, run: (tx: Transaction) => Promise<T>) {
    return super.transaction(owner, key, tx => run({...tx, lockRecordIdentity: async () => {}}));
  }
  async readImportedJournalOriginal(owner: string, spaceId: string, id: string, sourceId: string) {
    const current = this.rows.get(id);
    if (current?.ownerId !== owner || current.source.id !== sourceId ||
      (current.source.original as {spaceId?: string}).spaceId !== spaceId) return null;
    return this.historyRows.find(row => row.ownerId === owner && row.id === id && row.revision === 1) ?? null;
  }
}

test('same historical diary command verifies the immutable imported revision after a normal edit', async () => {
  const repository = new JournalFixture();
  const origin = 'https://diary-fixture.example.test';
  const email = 'diary-owner@example.test';
  const root = '/api/platform/personal';
  const config = {...scope, baseURL: origin, ownerEmail: email, databaseName: 'lifeos_platform_test_local',
    allowedTypes: ['journal'], approval: 'personal-manual-v1'} as const;
  const service = new PersonalService(repository, config);
  let identity: 'owner' | 'foreign' | 'anonymous' = 'owner';
  let permitted = true;
  let afterOriginal: (() => void) | undefined;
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
    if (init?.method === 'PATCH') headers.set('origin', origin);
    const response = await handler(new Request(origin + path, {...init, headers}));
    if (path.startsWith(root + '/journal/') && !path.endsWith('/history')) afterCurrentRead?.();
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
  const readOriginal = async (id: string, sourceId: string) => {
    const original = await service.readImportedJournalOriginal(scope.ownerId, scope.spaceId, id, sourceId);
    afterOriginal?.();
    return original;
  };
  const importWith = (faults?: {loseResponse: boolean}) =>
    new SyntheticDiaryImport(journalQualificationStore(repository, scope, {read: readJournal, readOriginal}, key, faults), authorize);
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
  const session = new PersonalMutationSession({binding: scope, fetcher, verifyReadback: true});
  await session.submit(makePersonalCommand(scope, 'journal', id, edits, 'diary-ordinary-edit-1', true, 1));
  assert.equal(session.getSnapshot().phase, 'saved');
  assert.equal(session.getSnapshot().saved?.revision, 2);
  const detail = await readJournalOriginal(fetcher, id, scope);
  assert.equal(detail.current.text, edits.text);
  assert.equal(detail.original.text, first.body);
  assert.equal(detail.original.occurredOn, first.date);
  const search = await loadPersonalSearch(edits.text, {type: 'journal', id}, undefined, fetcher, {monthDay: '03-01'});
  assert.deepEqual(search.rows.map(row => [row.id, row.sourceId, row.revision]), [[id, id, 2]]);
  assert.equal(search.detail?.text, edits.text);
  assert.deepEqual((await loadPersonalSearch(first.sourcePath, null, undefined, fetcher)).rows, []);

  for (let revision = 2; revision <= 101; revision++) {
    const edited = await fetcher(root + '/journal/' + id, {
      method: 'PATCH', headers: {origin, 'content-type': 'application/json', 'idempotency-key': 'diary-ordinary-edit-' + revision},
      body: JSON.stringify({spaceId: scope.spaceId, confirmed: true, expectedRevision: revision,
        fields: {...edits, text: revision === 101 ? edits.text : 'Synthetic revision ' + revision}}),
    });
    assert.equal(edited.status, 200);
  }
  const current = await readJournal(id);
  assert.equal(current.revision, 102);
  assert.equal(current.draft.text, edits.text);
  for (const limit of [undefined, 100]) {
    const response = await fetcher(root + '/journal/' + id + '/history' + (limit ? '?limit=' + limit : ''));
    assert.equal(response.status, 200);
    const page = await response.json();
    assert.equal(page.truncated, true);
    assert.equal(page.items.length, limit ?? 50);
    assert.ok(page.items.every((entry: {revision: number}) => entry.revision > 1));
  }
  assert.equal((await fetcher(root + '/journal/' + id + '/history?revision=1')).status, 400);
  assert.equal(await service.readImportedJournalOriginal(scope.ownerId, 'other-space', id, id), null);
  await assert.rejects(service.readImportedJournalOriginal('synthetic-foreign', scope.spaceId, id, id), {code: 'OWNER_ONLY'});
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
  afterOriginal = () => {identity = 'anonymous';};
  await assert.rejects(importWith().reconcile(scope, input, command));
  identity = 'owner';
  afterOriginal = () => {afterCurrentRead = () => {identity = 'anonymous';};};
  await assert.rejects(importWith().reconcile(scope, input, command), /DIARY_SESSION_DENIED/);
  afterCurrentRead = undefined;
  afterOriginal = undefined;
  identity = 'owner';

  const stored = repository.rows.get(id)!;
  afterOriginal = () => {repository.rows.delete(id);};
  await assert.rejects(importWith().reconcile(scope, input, command), /DIARY_NATIVE_IDENTITY_CONFLICT/);
  afterOriginal = undefined;
  repository.rows.delete(id);
  await assert.rejects(importWith().reconcile(scope, input, command), /DIARY_NATIVE_IDENTITY_CONFLICT/);
  repository.rows.set(id, {...stored, source: {...stored.source, id: '10000000-0000-4000-a000-000000000001'}});
  await assert.rejects(importWith().reconcile(scope, input, command), /DIARY_NATIVE_IDENTITY_CONFLICT/);
  repository.rows.set(id, stored);
  repository.historyRows = repository.historyRows.filter(row => row.revision !== 1);
  await assert.rejects(importWith().reconcile(scope, input, command), /DIARY_NATIVE_IMPORTED_REVISION_MISSING/);
});
