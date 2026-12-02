import assert from 'node:assert/strict';
import test from 'node:test';
import { readJournalActivity } from '../src/personal-daily/activity-review/journal-source.ts';
import { activitySourceLocation, readActivitySource } from '../src/personal-daily/activity-review/source-revision.ts';
import type { PublicEntry } from '../src/platform/contracts.ts';
import { journalFixture, journalStatus } from './helpers/journal-history.ts';

test('daily activity pins the source link to the observed journal revision without publishing body text', async () => {
  const entry = { ...journalFixture(1, '2026-11-24', 'Synthetic private body'), revision: 2 };
  const projection = await readJournalActivity(async path => {
    if (path === '/api/platform/personal/status') return Response.json(journalStatus);
    assert.equal(path, '/api/platform/personal/journal/snapshot');
    return Response.json({
      scope: 'full-current-snapshot', truncated: false, total: 1,
      items: [entry], observedAt: '2026-11-24T16:00:00.000Z',
    });
  });
  assert.equal(projection.state, 'ready');
  const row = projection.entries[0];
  assert.equal(row.href, '/personal/journal?record=' + entry.id);
  assert.ok('sourceHref' in row);
  assert.equal(row.sourceHref, '/personal/activity/source?record=' + entry.id
    + '&source=' + entry.source.id + '&revision=2&date=2026-11-24');
  assert.doesNotMatch(JSON.stringify(projection), /Synthetic private body/);
});

const original = journalFixture(1, '2026-11-24', 'Synthetic first input');
function version(revision: number, text: string): PublicEntry {
  return { ...original, revision, draft: { ...original.draft, text } as PublicEntry['draft'] };
}
const selected = version(2, 'Synthetic selected revision');
const current = version(3, 'Synthetic later revision');
const pin = { id: original.id, sourceId: original.source.id, revision: 2 };

function sourceFixture(items: unknown[], options: { truncated?: boolean; denial?: number; changeBinding?: object } = {}) {
  const paths: string[] = [];
  let statusReads = 0;
  const abort = new AbortController();
  const fetcher: typeof fetch = async (path, init) => {
    paths.push(String(path));
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(init?.cache, 'no-store');
    assert.equal(init?.signal, abort.signal);
    assert.equal(init?.method ?? 'GET', 'GET');
    if (path === '/api/platform/personal/status') {
      statusReads++;
      return Response.json(statusReads === 2 ? { ...journalStatus, ...options.changeBinding } : journalStatus);
    }
    assert.equal(path, '/api/platform/personal/journal/' + original.id + '/history');
    if (options.denial) return Response.json({ text: 'Synthetic unauthorized body' }, { status: options.denial });
    return Response.json({ scope: 'bounded-record-history', truncated: options.truncated ?? false, items });
  };
  return { paths, read: (reference = pin) => readActivitySource(reference, abort.signal, fetcher) };
}

test('source reader opens the pinned history revision after correction and returns only its body', async () => {
  const fixture = sourceFixture([current, selected, original]);
  assert.deepEqual(await fixture.read(), {
    state: 'ready', revision: 2, currentRevision: 3, title: 'Synthetic diary 1',
    text: 'Synthetic selected revision', occurredOn: '2026-11-24',
  });
  assert.deepEqual(fixture.paths, [
    '/api/platform/personal/status', '/api/platform/personal/journal/' + original.id + '/history', '/api/platform/personal/status',
  ]);
  assert.deepEqual(await fixture.read({ ...pin, revision: 1 }), {
    state: 'ready', revision: 1, currentRevision: 3, title: 'Synthetic diary 1',
    text: 'Synthetic first input', occurredOn: '2026-11-24',
  });
});

test('source reader never substitutes current or initial content for a revision outside bounded history', async () => {
  const fixture = sourceFixture([current], { truncated: true });
  for (const revision of [1, 2]) {
    assert.deepEqual(await fixture.read({ ...pin, revision }), { state: 'outside-history' });
  }
  assert.deepEqual(await fixture.read({ ...pin, revision: 4 }), { state: 'unavailable' });
});

test('source reader conceals unavailable or unverified histories without returning any record fields', async () => {
  for (const denial of [401, 403, 404]) {
    assert.deepEqual(await sourceFixture([], { denial }).read(), { state: 'unavailable' });
  }
  for (const changeBinding of [{ ownerId: 'another-owner' }, { spaceId: 'another-space' }, { allowedTypes: ['todo'] }]) {
    assert.deepEqual(await sourceFixture([current, selected, original], { changeBinding }).read(), { state: 'unavailable' });
  }
  assert.deepEqual(await sourceFixture([current, selected, original]).read({ ...pin, sourceId: original.id }), { state: 'unavailable' });
  assert.deepEqual(await sourceFixture([current, original]).read(), { state: 'unknown' });
  assert.deepEqual(await sourceFixture([], { denial: 503 }).read(), { state: 'unknown' });
});

test('source return path is local and keeps the validated date, period and record without URL authority', () => {
  const query = { record: pin.id, source: pin.sourceId, revision: '2', date: '2026-11-24', period: 'month' };
  assert.deepEqual(activitySourceLocation(query), {
    pin, returnHref: '/personal/activity?date=2026-11-24&period=month&sourceRecord=' + original.id,
  });
  for (const revision of [['2', '3'], '02', '-1', '2147483648']) {
    assert.equal(activitySourceLocation({ ...query, revision }).pin, null);
  }
  assert.deepEqual(activitySourceLocation({ date: '2026-02-30', record: '//example.test', period: 'constructor' }), {
    pin: null, returnHref: '/personal/activity',
  });
  assert.equal(activitySourceLocation({ ...query, period: '//example.test' }).returnHref,
    '/personal/activity?date=2026-11-24&sourceRecord=' + original.id);
});
