import { createHash } from 'node:crypto';
import { aiUnavailable } from '../platform/ai.ts';
import { checkCaptureSignal, previewCapture, referenceDate, validateCaptureRequest, waitForCaptureSignal, type CaptureKind } from '../platform/capture.ts';
import { object, PlatformError } from '../platform/domain.ts';
import { readJSONBody } from '../platform/request-boundary.ts';
import type { PersonalConfig } from './config.ts';
import { bindOpenAIAssistant, openAIModel, type AssistantExtractor, type ConfigurationFence, type OpenAIAssistantRuntime } from './openai-assistant.ts';
import { allowedAssistantProposalKinds, validateAssistantProposalRequest, validateAssistantProposals } from './assistant-proposals.ts';

const assistantPath = /^\/api\/platform\/personal\/assistant\/(status|preview)\/?$/;
const revisionPattern = /^[A-Za-z0-9_-]{1,96}$/;
// Bump the public contract version when fixed extraction semantics change
// independently of the model or private generation.
const openAIDefinition = JSON.stringify(['assistant-preview-v1', openAIModel]);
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
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
  const recheckOwner = async () => {
    checkCaptureSignal(signal);
    await waitForCaptureSignal(context.assertOwner(), signal);
    checkCaptureSignal(signal);
  };
  function assertFence(fence?: ConfigurationFence) {
    if (fence && fence.isCurrent() !== true) {
      throw new PlatformError(409, 'CAPTURE_CONFIGURATION_CHANGED', '模型配置已变化，请重新读取配置后再预填。');
    }
  }
  async function selectConfigurationRevision() {
    if (!mode || !extractor?.assertCurrent || !extractor.selectConfigurationFence) return;
    if (extractor.aiProvider === 'openai' && !context.openAI) return;
    const fence = await waitForCaptureSignal(extractor.selectConfigurationFence(signal), signal);
    if (!fence || !Number.isSafeInteger(fence.generation) || fence.generation < 1 || typeof fence.isCurrent !== 'function') return;
    const provenance = extractor.provenance;
    let providerRevision: string | undefined;
    if (extractor.aiProvider === 'openai') {
      providerRevision = `openai-${openAIDefinition}-${fence.generation}`;
    } else if (extractor.supportsDispatchFence === true && provenance?.provider === 'volcengine-ark' && provenance.mode === mode &&
        fence.generation === provenance.configurationRevision &&
        Number.isSafeInteger(provenance.materialRevision) && provenance.materialRevision > 0) {
      providerRevision = `ark-v1-${provenance.configurationRevision}-${provenance.materialRevision}`;
    }
    if (providerRevision) {
      const revision = createHash('sha256')
        .update(JSON.stringify(['assistant-revision-v2', binding.ownerId, binding.spaceId, providerRevision]))
        .digest('base64url');
      await waitForCaptureSignal(extractor.assertCurrent({ signal }), signal);
      await recheckOwner();
      assertFence(fence);
      return {revision, fence};
    }
  }
  if (status) {
    const selection = await selectConfigurationRevision();
    assertFence(selection?.fence);
    const readyMode = mode === 'approved-live' && !selection ? null : mode;
    return Response.json({
      binding, model: { configured: readyMode === 'approved-live', mode: readyMode, configurationRevision: selection?.revision }, allowedKinds,
      ...(readyMode && supportsProposals ? { proposalKinds } : {}),
    }, { headers: privateHeaders });
  }

  const body = object(await readJSONBody(request), ['text', 'kind', 'kinds', 'timeZone', 'confirmSend', 'expectedConfigurationRevision']);
  const expected = body.expectedConfigurationRevision;
  if (expected !== undefined && (typeof expected !== 'string' || !revisionPattern.test(expected))) {
    throw new PlatformError(400, 'INVALID_ASSISTANT_CONFIGURATION_REVISION', '助手配置版本无效。');
  }
  async function previewRevision() {
    const selection = await selectConfigurationRevision();
    assertFence(selection?.fence);
    if (expected !== undefined && selection?.revision !== expected) {
      throw new PlatformError(409, 'CAPTURE_CONFIGURATION_CHANGED', '模型配置已变化，请重新读取配置后再预填。');
    }
    // Only an authoritative witness can prove the live runtime is still approved
    // after checking the request owner. Synthetic previews retain their old mode.
    if (mode === 'approved-live' && !selection) return aiUnavailable();
    return selection;
  }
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
    const selection = await previewRevision();
    if (!supportsProposals || !extractor.extractProposals) return aiUnavailable();

    const day = referenceDate(new Date(), input.timeZone);
    await recheckOwner();
    assertFence(selection?.fence);
    try {
      const result = await waitForCaptureSignal(extractor.extractProposals(input, { referenceDate: day, signal }), signal);
      const allowed = allowedAssistantProposalKinds(config).filter(kind => input.kinds.includes(kind));
      const items = validateAssistantProposals({ items: result }, allowed);
      if (extractor.assertCurrent) await waitForCaptureSignal(extractor.assertCurrent({ signal }), signal);
      await recheckOwner();
      assertFence(selection?.fence);
      return Response.json({
        binding, configurationRevision: selection?.revision, preview: { version: 'proposal-set-v1', items, referenceDate: day, timeZone: input.timeZone },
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
  const selection = await previewRevision();
  if (!mode) return aiUnavailable();

  // Reuse the current-message SDK's bounded preview. There is no writer, run
  // ledger, retrieval or tool execution on this route.
  await recheckOwner();
  assertFence(selection?.fence);
  const dispatchFence = extractor?.supportsDispatchFence === true
    ? { checkOwner: recheckOwner, assertCurrent: () => assertFence(selection?.fence) } : undefined;
  const preview = await previewCapture(input, new Date(), extractor, { signal, dispatchFence }).catch(async error => {
    await recheckOwner();
    throw error;
  });
  await recheckOwner();
  assertFence(selection?.fence);
  return Response.json({ binding, configurationRevision: selection?.revision, preview }, { headers: privateHeaders });
}
