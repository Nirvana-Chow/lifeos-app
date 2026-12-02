import {validateAssistantProposals, type AssistantProposal, type AssistantProposalKind} from '../personal-candidate/assistant-proposals.ts';
import type {PersonalBinding} from '../personal-candidate/client';

type ModelMode = 'approved-live' | 'synthetic-sdk-test';
export type AssistantStatus = {binding: PersonalBinding; canDraftTodo: boolean; proposalKinds: AssistantProposalKind[] | null; mode: ModelMode | null};
export type AssistantPreview = {title: string; body: string; date: string | null};

const kinds = ['todo', 'calendar', 'memo'] as const;
const basePath = '/api/platform/personal/assistant';

function object(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function readBinding(value: unknown, ownerId: string): PersonalBinding | null {
  const entry = object(value);
  return entry?.ownerId === ownerId && typeof entry.spaceId === 'string' && entry.spaceId.length > 0
    ? {ownerId, spaceId: entry.spaceId} : null;
}

export function readAssistantStatus(value: unknown, ownerId: string): AssistantStatus | null {
  const entry = object(value);
  if (!entry) return null;
  const binding = readBinding(entry.binding, ownerId);
  const model = object(entry.model);
  if (!binding || !model || !Array.isArray(entry.allowedKinds) || typeof model.configured !== 'boolean') return null;
  const mode = model.mode === 'approved-live' && model.configured ? model.mode
    : model.mode === 'synthetic-sdk-test' ? model.mode : null;
  const offered = entry.proposalKinds;
  if (offered !== undefined && !Array.isArray(offered)) return null;
  return {binding, canDraftTodo: entry.allowedKinds.includes('todo'),
    proposalKinds: offered === undefined ? null : kinds.filter(kind => offered.includes(kind)), mode};
}

export function readAssistantPreview(value: unknown, expected: PersonalBinding): AssistantPreview | null {
  const entry = object(value);
  if (!entry || readBinding(entry.binding, expected.ownerId)?.spaceId !== expected.spaceId) return null;
  const fields = object(object(entry.preview)?.fields);
  if (!fields || typeof fields.title !== 'string' || typeof fields.body !== 'string' ||
    !(fields.date === null || typeof fields.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(fields.date))) return null;
  return {title: fields.title, body: fields.body, date: fields.date};
}

async function readResponse(request: RequestInit, signal: AbortSignal, action: 'status' | 'preview') {
  const response = await fetch(`${basePath}/${action}`, {...request, signal, cache: 'no-store', credentials: 'same-origin', redirect: 'error'});
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return null;
  return response.json() as Promise<unknown>;
}

export async function getAssistantStatus(ownerId: string, signal: AbortSignal) {
  return readAssistantStatus(await readResponse({}, signal, 'status'), ownerId);
}

export async function previewAssistantTodo(text: string, binding: PersonalBinding, signal: AbortSignal) {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const response = await readResponse({
    method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({text, kind: 'todo', timeZone, confirmSend: true}),
  }, signal, 'preview');
  return readAssistantPreview(response, binding);
}

export async function previewAssistantProposals(text: string, kinds: AssistantProposalKind[], binding: PersonalBinding, signal: AbortSignal) {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const entry = object(await readResponse({
    method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({text, kinds, timeZone, confirmSend: true}),
  }, signal, 'preview'));
  if (!entry || readBinding(entry.binding, binding.ownerId)?.spaceId !== binding.spaceId) return null;
  const preview = object(entry.preview);
  if (preview?.version !== 'proposal-set-v1') return null;
  try {
    const proposals: AssistantProposal[] = validateAssistantProposals({items: preview.items}, kinds);
    return proposals;
  } catch {
    return null;
  }
}
