import type { PersonalBinding, PersonalFetch } from '../personal-candidate/client.ts';

export const cookingStatusPath = '/api/platform/personal/status';
export type CookingAccess = PersonalBinding & { writable: boolean };

function statusWithBinding(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const status = value as Record<string, unknown>;
  if (status.scope !== 'personal-manual-candidate' || typeof status.ownerId !== 'string' || typeof status.spaceId !== 'string'
    || !/^[A-Za-z0-9_-]{6,80}$/.test(status.ownerId) || !/^[A-Za-z0-9_-]{8,80}$/.test(status.spaceId)) return null;
  return {
    ownerId:status.ownerId, spaceId:status.spaceId, writable:status.writable === true,
    storageVerified:status.storageVerified, cookingEnabled:status.cookingEnabled,
  };
}

export function parseCookingAccess(value: unknown): CookingAccess | null {
  const status = statusWithBinding(value);
  if (status?.storageVerified !== true || status.cookingEnabled !== true) return null;
  return { ownerId:status.ownerId, spaceId:status.spaceId, writable:status.writable };
}

export function sameCookingBinding(first: PersonalBinding | null, second: PersonalBinding | null) {
  return !!first && !!second && first.ownerId === second.ownerId && first.spaceId === second.spaceId;
}

export const cookingReadOptions = (signal: AbortSignal): RequestInit => ({
  credentials:'same-origin', cache:'no-store', signal,
});

export const cookingUnavailable = '当前空间的做饭记录尚未开放。';

export class CookingScopeLost extends Error {
  constructor(message = '本人身份或做饭记录权限已变化，请重新读取。') { super(message); }
}

export async function assertCookingResponseAccess(response: Response, missingMessage?: string) {
  if (response.status === 401) throw new CookingScopeLost('登录已失效，请重新登录后读取做饭记录。');
  if (response.status === 403) throw new CookingScopeLost('当前账号没有读取做饭记录的权限。');
  if (response.status !== 404) return;
  const body = await response.clone().json().catch(() => null);
  if (body?.error?.code === 'PERSONAL_MODULE_UNAVAILABLE') throw new CookingScopeLost(cookingUnavailable);
  if (missingMessage) throw new CookingScopeLost(missingMessage);
}

export async function readCookingAccess(fetcher: PersonalFetch, signal: AbortSignal, requireRecipeSelection=false) {
  const response = await fetcher(cookingStatusPath, cookingReadOptions(signal));
  await assertCookingResponseAccess(response, cookingUnavailable);
  if (!response.ok) throw Error('暂时无法核对做饭记录权限，请重试。');
  const value=await response.json();
  if(requireRecipeSelection&&value?.recipeSelectionEnabled!==true)throw new CookingScopeLost('个人菜谱收藏尚未开放。');
  return parseCookingAccess(value);
}

export async function verifyCookingMutationAccess(
  response: Response,
  input: RequestInfo | URL,
  binding: PersonalBinding,
) {
  await assertCookingResponseAccess(response, input === cookingStatusPath ? cookingUnavailable : undefined);
  if (input !== cookingStatusPath || !response.ok) return;
  const status = statusWithBinding(await response.clone().json());
  if (status && (!sameCookingBinding(status, binding) || status.storageVerified === false || status.cookingEnabled === false)) {
    throw new CookingScopeLost();
  }
  if (status?.storageVerified !== true || status.cookingEnabled !== true) {
    throw Error('暂时无法核对做饭记录权限。');
  }
}
