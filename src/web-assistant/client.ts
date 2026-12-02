import {validateAssistantProposals, type AssistantProposal, type AssistantProposalKind} from '../personal-candidate/assistant-proposals.ts';
import type {PersonalBinding} from '../personal-candidate/client';

type ModelMode = 'approved-live' | 'synthetic-sdk-test';
export type AssistantStatus = {binding: PersonalBinding; canDraftTodo: boolean; proposalKinds: AssistantProposalKind[] | null; mode: ModelMode | null; configurationRevision: string | null};
export class AssistantConfigurationChanged extends Error {}
export type AssistantPreview = {title: string; body: string; date: string | null};

const revisionPattern = /^[A-Za-z0-9_-]{1,96}$/;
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
    proposalKinds: offered === undefined ? null : kinds.filter(kind => offered.includes(kind)), mode,
    configurationRevision: mode && typeof model.configurationRevision === 'string' && revisionPattern.test(model.configurationRevision)
      ? model.configurationRevision : null};
}

function boundPreview(value: unknown, expected: PersonalBinding, revision: string | null) {
  const entry = object(value);
  if (!entry || readBinding(entry.binding, expected.ownerId)?.spaceId !== expected.spaceId) return null;
  if (entry.configurationRevision !== (revision ?? undefined)) throw new AssistantConfigurationChanged();
  return object(entry.preview);
}

export function readAssistantPreview(value: unknown, expected: PersonalBinding, revision: string | null = null): AssistantPreview | null {
  const preview = boundPreview(value, expected, revision);
  const fields = object(preview?.fields);
  if (!fields || typeof fields.title !== 'string' || typeof fields.body !== 'string' ||
    !(fields.date === null || typeof fields.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(fields.date))) return null;
  return {title: fields.title, body: fields.body, date: fields.date};
}

async function readResponse(request: RequestInit, signal: AbortSignal, action: 'status' | 'preview') {
  const response = await fetch(`${basePath}/${action}`, {...request, signal, cache: 'no-store', credentials: 'same-origin', redirect: 'error'});
  if (action === 'preview' && response.status === 409) throw new AssistantConfigurationChanged();
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return null;
  return response.json() as Promise<unknown>;
}

export async function getAssistantStatus(ownerId: string, signal: AbortSignal) {
  return readAssistantStatus(await readResponse({}, signal, 'status'), ownerId);
}

export async function previewAssistantTodo(text: string, {binding, configurationRevision}: AssistantStatus, signal: AbortSignal) {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const response = await readResponse({
    method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({text, kind: 'todo', timeZone, confirmSend: true, expectedConfigurationRevision: configurationRevision ?? undefined}),
  }, signal, 'preview');
  return readAssistantPreview(response, binding, configurationRevision);
}

export async function previewAssistantProposals(text: string, kinds: AssistantProposalKind[], {binding, configurationRevision}: AssistantStatus, signal: AbortSignal) {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const response = await readResponse({
    method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({text, kinds, timeZone, confirmSend: true, expectedConfigurationRevision: configurationRevision ?? undefined}),
  }, signal, 'preview');
  const preview = boundPreview(response, binding, configurationRevision);
  if (preview?.version !== 'proposal-set-v1') return null;
  try {
    const proposals: AssistantProposal[] = validateAssistantProposals({items: preview.items}, kinds);
    return proposals;
  } catch {
    return null;
  }
}
