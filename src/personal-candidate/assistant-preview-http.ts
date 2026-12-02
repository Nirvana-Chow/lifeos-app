import { aiUnavailable } from '../platform/ai.ts';
import { checkCaptureSignal, previewCapture, referenceDate, validateCaptureRequest, waitForCaptureSignal, type CaptureKind } from '../platform/capture.ts';
import { object, PlatformError } from '../platform/domain.ts';
import { readJSONBody } from '../platform/request-boundary.ts';
import type { PersonalConfig } from './config.ts';
import { bindOpenAIAssistant, type AssistantExtractor, type OpenAIAssistantRuntime } from './openai-assistant.ts';
import { allowedAssistantProposalKinds, validateAssistantProposalRequest, validateAssistantProposals } from './assistant-proposals.ts';

const assistantPath = /^\/api\/platform\/personal\/assistant\/(status|preview)\/?$/;
const privateHeaders = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', Vary: 'Cookie' };

export async function handleAssistantPreview(
  request: Request,
  url: URL,
  context: {
    config: Pick<PersonalConfig, 'baseURL' | 'ownerId' | 'spaceId' | 'allowedTypes' | 'calendarEnabled'>;
    storageVerified: boolean;
    assertOwner: () => Promise<void>;
    extractor?: AssistantExtractor;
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
  const proposalKinds = allowedAssistantProposalKinds(config);
  const supportsProposals = extractor?.aiProvider === 'openai' && !!extractor.aiMode && !!extractor.extractProposals;
  const mode = allowedKinds.length || (supportsProposals && proposalKinds.length) ? extractor?.aiMode ?? null : null;
  if (status) {
    return Response.json({
      binding, model: { configured: mode === 'approved-live', mode }, allowedKinds,
      ...(supportsProposals ? { proposalKinds } : {}),
    }, { headers: privateHeaders });
  }

  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
  const recheckOwner = async () => {
    checkCaptureSignal(signal);
    await waitForCaptureSignal(context.assertOwner(), signal);
    checkCaptureSignal(signal);
  };
  const body = object(await readJSONBody(request), ['text', 'kind', 'kinds', 'timeZone', 'confirmSend']);
  const requireConsent = () => {
    if (body.confirmSend !== true) {
      throw new PlatformError(400, 'ASSISTANT_CONSENT_REQUIRED', '请确认将本次输入发送给助手。');
    }
  };
  if (Object.hasOwn(body, 'kinds')) {
    if (Object.hasOwn(body, 'kind')) {
      throw new PlatformError(400, 'INVALID_ASSISTANT_PROPOSAL', '请选择一种助手预览方式。');
    }
    const input = validateAssistantProposalRequest({ text: body.text, kinds: body.kinds, timeZone: body.timeZone });
    if (input.kinds.some(kind => !proposalKinds.includes(kind))) {
      throw new PlatformError(403, 'PERSONAL_TYPE_DENIED', '此本人记录类别未开放。');
    }
    requireConsent();
    if (!supportsProposals || !extractor.extractProposals) return aiUnavailable();

    const day = referenceDate(new Date(), input.timeZone);
    await recheckOwner();
    try {
      const result = await waitForCaptureSignal(extractor.extractProposals(input, { referenceDate: day, signal }), signal);
      const allowed = allowedAssistantProposalKinds(config).filter(kind => input.kinds.includes(kind));
      const items = validateAssistantProposals({ items: result }, allowed);
      if (extractor.assertCurrent) await waitForCaptureSignal(extractor.assertCurrent({ signal }), signal);
      await recheckOwner();
      return Response.json({
        binding, preview: { version: 'proposal-set-v1', items, referenceDate: day, timeZone: input.timeZone },
      }, { headers: privateHeaders });
    } catch (error) {
      await recheckOwner();
      if (error instanceof PlatformError && error.code === 'CAPTURE_CONFIGURATION_CHANGED') {
        throw new PlatformError(409, error.code, '模型配置已变化，请重新读取配置后再预填。');
      }
      throw new PlatformError(503, 'CAPTURE_PREVIEW_UNAVAILABLE', '记录建议暂不可用，请保留原输入。');
    }
  }
  const input = validateCaptureRequest({ text: body.text, kind: body.kind, timeZone: body.timeZone, adapter: 'ai' });
  if (!allowedKinds.includes(input.kind)) {
    throw new PlatformError(403, 'PERSONAL_TYPE_DENIED', '此本人记录类别未开放。');
  }
  requireConsent();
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
