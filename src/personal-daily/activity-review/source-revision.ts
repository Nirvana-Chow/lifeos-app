import { ownerRecord, recordFields } from '../../personal-candidate/record-model.ts';
import { validateId, validateRevision } from '../../platform/domain.ts';
import { activityDate, periodLabels } from './activity.mjs';

type Query = Record<string, string | string[] | undefined>;
type SourcePin = { id: string; sourceId: string; revision: number };
type SourceRead =
  | { state: 'ready'; revision: number; currentRevision: number; title: string; text: string; occurredOn: string | null }
  | { state: 'unavailable' | 'outside-history' | 'unknown' };

export function activitySourceLocation(query: Query) {
  const date = activityDate(query.date);
  const back = new URLSearchParams();
  if (date) {
    back.set('date', date);
    if (typeof query.period === 'string' && Object.hasOwn(periodLabels, query.period)) back.set('period', query.period);
    try { back.set('sourceRecord', validateId(query.record)); } catch { /* Return to the date alone. */ }
  }
  const returnHref = '/personal/activity' + (back.size ? '?' + back : '');

  try {
    if (typeof query.revision !== 'string' || !/^[1-9][0-9]{0,9}$/.test(query.revision)) throw Error();
    return {
      returnHref,
      pin: { id: validateId(query.record), sourceId: validateId(query.source), revision: validateRevision(Number(query.revision)) },
    };
  } catch {
    return { returnHref, pin: null };
  }
}

const unavailable = Symbol();

/** Read a single record's existing bounded history under the same owner and space throughout. */
export async function readActivitySource(pin: SourcePin, signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<SourceRead> {
  async function read(path: string) {
    const response = await fetcher('/api/platform/personal/' + path, { credentials: 'same-origin', cache: 'no-store', signal });
    if ([401, 403, 404].includes(response.status)) throw unavailable;
    if (!response.ok) throw Error();
    return response.json();
  }
  async function binding() {
    const value: { ownerId?: unknown; spaceId?: unknown; storageVerified?: unknown; allowedTypes?: unknown } | null = await read('status');
    if (typeof value?.ownerId !== 'string' || !value.ownerId || typeof value.spaceId !== 'string' || !value.spaceId
      || value.storageVerified !== true || !Array.isArray(value.allowedTypes)) throw Error();
    if (!value.allowedTypes.includes('journal')) throw unavailable;
    return { ownerId: value.ownerId, spaceId: value.spaceId };
  }

  try {
    const before = await binding();
    const history: { scope?: unknown; truncated?: unknown; items?: unknown } | null = await read('journal/' + pin.id + '/history');
    const after = await binding();
    if (before.ownerId !== after.ownerId || before.spaceId !== after.spaceId) return { state: 'unavailable' };
    if (history?.scope !== 'bounded-record-history' || typeof history.truncated !== 'boolean'
      || !Array.isArray(history.items) || history.items.length < 1 || history.items.length > 100) return { state: 'unknown' };

    const rows = history.items.map(row => ownerRecord(row, 'journal', before.spaceId));
    const current = rows[0];
    const oldest = rows.at(-1)!;
    if (rows.some((row, index) => row.id !== pin.id || row.source.id !== current.source.id
      || (index > 0 && row.revision !== rows[index - 1].revision - 1))
      || history.truncated !== (oldest.revision > 1)) return { state: 'unknown' };
    if (current.source.id !== pin.sourceId) return { state: 'unavailable' };

    const selected = rows.find(row => row.revision === pin.revision);
    if (!selected) return { state: pin.revision < oldest.revision ? 'outside-history' : 'unavailable' };
    const { title, text, occurredOn } = recordFields(selected, 'journal');
    return { state: 'ready', revision: selected.revision, currentRevision: current.revision, title, text, occurredOn };
  } catch (cause) {
    return { state: cause === unavailable ? 'unavailable' : 'unknown' };
  }
}
