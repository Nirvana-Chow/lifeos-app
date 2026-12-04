import {z} from 'zod';
import {namedTodoTopicOperations} from './named-todo-topics.ts';

export const namedTodoTopicManagementVersion = 'named-todo-topic-approval-v1';
const binding = {
  id: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
  operationId: z.enum(namedTodoTopicOperations.map(operation => operation.id)),
};
const commandId = z.uuid().transform(value => value.toLowerCase());
const revision = z.number().int().min(0).max(2147483647);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const expectation = {expectedGrantDigest: digest, expectedApprovalRevision: revision};

export const namedTopicApprovalReadSchema = z.strictObject({...binding, commandId: commandId.optional()});
export const namedTopicApprovalChangeBodySchema = z.strictObject({...expectation, commandId, approved: z.boolean(), confirmed: z.literal(true)});
export const namedTopicApprovalChangeSchema = namedTopicApprovalChangeBodySchema.extend(binding);
const namedTopicApprovalResultSchema = z.strictObject({
  approval: z.strictObject({...binding, grantDigest: digest, revision, approved: z.boolean()}),
  receipt: z.strictObject({...binding, ...expectation, commandId, revision, approved: z.boolean()}).nullable(),
});

export type NamedTopicApprovalRead = z.infer<typeof namedTopicApprovalReadSchema>;
export type NamedTopicApprovalChange = z.infer<typeof namedTopicApprovalChangeSchema>;
export type NamedTopicApprovalResult = z.infer<typeof namedTopicApprovalResultSchema>;

export function readNamedTopicApprovalResult(input: NamedTopicApprovalRead, value: unknown): NamedTopicApprovalResult | null {
  const parsed = namedTopicApprovalResultSchema.safeParse(value);
  if (!parsed.success) return null;
  const {approval, receipt} = parsed.data;
  if (approval.id !== input.id || approval.operationId !== input.operationId || approval.revision === 0 && approval.approved) return null;
  if (receipt && (receipt.id !== input.id || receipt.operationId !== input.operationId || receipt.commandId !== input.commandId ||
    receipt.revision < receipt.expectedApprovalRevision || receipt.revision > receipt.expectedApprovalRevision + 1 ||
    receipt.revision > approval.revision || receipt.revision === 0 && receipt.approved ||
    receipt.revision === approval.revision && receipt.approved !== approval.approved)) return null;
  return parsed.data;
}

export function matchesNamedTopicApprovalCommand(input: NamedTopicApprovalChange, receipt: NamedTopicApprovalResult['receipt']) {
  return receipt !== null && receipt.id === input.id && receipt.operationId === input.operationId &&
    receipt.commandId === input.commandId && receipt.expectedGrantDigest === input.expectedGrantDigest &&
    receipt.expectedApprovalRevision === input.expectedApprovalRevision && receipt.approved === input.approved;
}
