import { z } from 'zod';
import { validateCalendarDate, validateCalendarSchedule, validateCalendarZone } from '../calendar-candidate/domain.ts';
import { PlatformError } from '../platform/domain.ts';
import type { PersonalConfig } from './config.ts';

const proposalKind = z.enum(['todo', 'calendar', 'memo']);
export type AssistantProposalKind = z.infer<typeof proposalKind>;

const proposalRequest = z.strictObject({
  text: z.string().max(16384).refine(text => !!text.trim() && !text.includes('\0')),
  kinds: z.array(proposalKind).min(1).max(3),
  timeZone: z.string().max(80),
});
export type AssistantProposalRequest = z.infer<typeof proposalRequest>;

export function validateAssistantProposalRequest(input: unknown): AssistantProposalRequest {
  const result = proposalRequest.safeParse(input);
  if (!result.success || new Set(result.data.kinds).size !== result.data.kinds.length) {
    throw new PlatformError(400, 'INVALID_ASSISTANT_PROPOSAL', '请填写有效文字并选择不同的记录类别。');
  }
  return { ...result.data, timeZone: validateCalendarZone(result.data.timeZone) };
}

export function allowedAssistantProposalKinds(config: Pick<PersonalConfig, 'allowedTypes' | 'calendarEnabled'>): AssistantProposalKind[] {
  const kinds: AssistantProposalKind[] = [];
  if (config.allowedTypes.includes('todo')) kinds.push('todo');
  if (config.calendarEnabled === true) kinds.push('calendar');
  if (config.allowedTypes.includes('journal') && config.allowedTypes.includes('topic')) kinds.push('memo');
  return kinds;
}

const draft = { title: z.string().max(240), body: z.string().max(16384) };
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
// Nested anyOf unions preserve the typed shapes in the provider's strict schema.
const schedule = z.union([
  z.strictObject({ kind: z.enum(['all-day']), startDate: date, endDate: date }),
  z.strictObject({
    kind: z.enum(['timed']),
    startAt: z.string().max(32),
    endAt: z.string().max(32),
    timeZone: z.string().max(80),
  }),
]);
const proposal = z.union([
  z.strictObject({ ...draft, kind: z.enum(['todo']), date: date.nullable() }),
  z.strictObject({ ...draft, kind: z.enum(['calendar']), schedule: schedule.nullable() }),
  z.strictObject({ ...draft, kind: z.enum(['memo']), date: date.nullable() }),
]);
export const assistantProposalOutput = z.strictObject({ items: z.array(proposal).max(5) });
export type AssistantProposal = z.infer<typeof proposal>;

export function validateAssistantProposals(output: unknown, allowedKinds: AssistantProposalKind[]): AssistantProposal[] {
  const { items } = assistantProposalOutput.parse(output);
  return items.map(item => {
    if (!allowedKinds.includes(item.kind) || item.title.includes('\0') || item.body.includes('\0')) {
      throw new Error('Invalid assistant proposal');
    }
    if (item.kind === 'calendar') {
      return { ...item, schedule: item.schedule === null ? null : validateCalendarSchedule(item.schedule) };
    }
    return { ...item, date: item.date === null ? null : validateCalendarDate(item.date) };
  });
}
