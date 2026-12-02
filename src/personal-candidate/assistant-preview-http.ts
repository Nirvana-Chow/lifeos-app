import { aiUnavailable } from '../platform/ai.ts';
import { checkCaptureSignal, previewCapture, validateCaptureRequest, waitForCaptureSignal, type CaptureExtractor, type CaptureKind } from '../platform/capture.ts';
import { object, PlatformError } from '../platform/domain.ts';
import { readJSONBody } from '../platform/request-boundary.ts';
import type { PersonalConfig } from './config.ts';
import { bindOpenAIAssistant, type OpenAIAssistantRuntime } from './openai-assistant.ts';

const assistantPath = /^\/api\/platform\/personal\/assistant\/(status|preview)\/?$/;
const privateHeaders = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', Vary: 'Cookie' };

export async function handleAssistantPreview(
  request: Request,
  url: URL,
  context: {
    config: Pick<PersonalConfig, 'baseURL' | 'ownerId' | 'spaceId' | 'allowedTypes'>;
    storageVerified: boolean;
    assertOwner: () => Promise<void>;
    extractor?: CaptureExtractor;
    openAI?: OpenAIAssistantRuntime;
  },
): Promise<Response | null> {
  const route = assistantPath.exec(url.pathname);
  if (!route) return null;
  const status = route[1] === 'status';
  const method = status ? 'GET' : 'POST';
  if (request.method !== method) {
    return Response.json(
      { error: { code: 'METHOD_NOT_ALLOWED', message: '此助手功能不支持该请求方式。' } },
      { status: 405, headers: { ...privateHeaders, Allow: method } },
    );
  }
  if (url.search || (status && request.body !== null)) {
    throw new PlatformError(400, 'INVALID_ASSISTANT_QUERY', '助手不接收附加查询条件。');
  }
  const { config } = context;
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  if (request.headers.has('authorization') || site === 'cross-site' || site === 'same-site' ||
      ((!status || origin !== null) && origin !== new URL(config.baseURL).origin)) {
    throw new PlatformError(403, 'OWNER_ONLY', '助手仅限同源本人会话。');
  }
  if (!context.storageVerified) {
    throw new PlatformError(503, 'ASSISTANT_UNAVAILABLE', '本人空间尚未核验，助手暂不可用。');
  }

  const binding = { ownerId: config.ownerId, spaceId: config.spaceId };
  const allowedKinds: CaptureKind[] = [];
  if (config.allowedTypes.includes('todo')) allowedKinds.push('todo');
  if (config.allowedTypes.includes('journal')) allowedKinds.push('life');
  const extractor = context.openAI ? bindOpenAIAssistant(context.openAI, binding, context.assertOwner) : context.extractor;
  const mode = allowedKinds.length ? extractor?.aiMode ?? null : null;
  if (status) {
    return Response.json({ binding, model: { configured: mode === 'approved-live', mode }, allowedKinds }, { headers: privateHeaders });
  }

  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
  const recheckOwner = async () => {
    checkCaptureSignal(signal);
    await waitForCaptureSignal(context.assertOwner(), signal);
    checkCaptureSignal(signal);
  };
  const body = object(await readJSONBody(request), ['text', 'kind', 'timeZone', 'confirmSend']);
  const input = validateCaptureRequest({ text: body.text, kind: body.kind, timeZone: body.timeZone, adapter: 'ai' });
  if (!allowedKinds.includes(input.kind)) {
    throw new PlatformError(403, 'PERSONAL_TYPE_DENIED', '此本人记录类别未开放。');
  }
  if (body.confirmSend !== true) {
    throw new PlatformError(400, 'ASSISTANT_CONSENT_REQUIRED', '请确认将本次输入发送给助手。');
  }
  if (!mode) return aiUnavailable();

  // Reuse the current-message SDK's bounded preview. There is no writer, run
  // ledger, retrieval or tool execution on this route.
  await recheckOwner();
  const preview = await previewCapture(input, new Date(), extractor, { signal }).catch(async error => {
    await recheckOwner();
    throw error;
  });
  await recheckOwner();
  return Response.json({ binding, preview }, { headers: privateHeaders });
}
