'use client';

import {MessageSquareText} from 'lucide-react';
import dynamic from 'next/dynamic';
import {usePathname, useRouter, useSearchParams} from 'next/navigation';
import {createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject} from 'react';
import type {PersonalBinding} from '../personal-candidate/client';
import type {AssistantProposal, AssistantProposalKind} from '../personal-candidate/assistant-proposals';
import type {PersonalEditorFields} from '../personal-candidate/editor';
import {useDeviceSessionActive} from '../session-duration/guard';
import {workspaceHref} from '../workbench/private-navigation';
import {Button} from '../ui-review/ui/button';
import {Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle} from '../ui-review/ui/dialog';
import {AssistantConfigurationChanged, getAssistantStatus, previewAssistantProposals, previewAssistantTodo, type AssistantPreview, type AssistantStatus} from './client';
import styles from './web-assistant.module.css';

type ReviewTodo = (fields: PersonalEditorFields, binding: PersonalBinding, trigger: HTMLElement | null, onSaved: () => void) => boolean;
type NavigateToTodo = (push: (href: string) => void) => boolean;
type AssistantBindings = {
  dialogId: string;
  open: (trigger: HTMLButtonElement) => void;
  expanded: boolean;
  floating: RefObject<HTMLButtonElement | null>;
  registerTodoReview: (review: ReviewTodo) => () => void;
  registerTodoNavigation: (navigate: NavigateToTodo) => () => void;
};
const AssistantContext = createContext<AssistantBindings | null>(null);

export function useWebAssistantTodoReview(review: ReviewTodo) {
  const register = useContext(AssistantContext)?.registerTodoReview;
  useLayoutEffect(() => register?.(review), [register, review]);
}

export function useWebAssistantTodoNavigation(navigate: NavigateToTodo) {
  const register = useContext(AssistantContext)?.registerTodoNavigation;
  useLayoutEffect(() => register?.(navigate), [register, navigate]);
}

export function WebAssistantHeaderButton() {
  return <AssistantButton position="header"/>;
}

function AssistantButton({position}: {position: 'header' | 'floating'}) {
  const assistant = useContext(AssistantContext);
  if (!assistant) return null;
  return <Button ref={position === 'floating' ? assistant.floating : undefined} type="button" size="icon" variant={position === 'header' ? 'ghost' : 'default'}
    className={position === 'header' ? `lo-icon-button ${styles.header}` : styles.floating}
    aria-label="网页助手" title="网页助手" aria-haspopup="dialog" aria-expanded={assistant.expanded}
    aria-controls={assistant.expanded ? assistant.dialogId : undefined} data-assistant-launcher={position}
    onClick={event => assistant.open(event.currentTarget)}>
    <MessageSquareText size={19} aria-hidden="true"/>
  </Button>;
}

const CalendarEditor = dynamic(() => import('../calendar-candidate/personal-workbench').then(module => module.PersonalCalendarWorkbench), {ssr: false});
const MemoEditor = dynamic(() => import('../personal-candidate/record-workbench').then(module => module.PersonalRecordWorkbench), {ssr: false});
const labels: Record<AssistantProposalKind, string> = {todo: '待办', calendar: '日程', memo: '随手记'};

type Draft = {spaceId: string; text: string};
type ProposalDraft = {id: number; fields: AssistantProposal; initial: AssistantProposal};
type TodoContinuation = {from: string; draft: Draft; policy: string; proposalId: number};
type ManualEdit = {kind: AssistantProposalKind; title?: string; body?: string; date?: string | null};
type Prepared = {draft: Draft; retainedEdits: ManualEdit[]} & (
  | {policy: string; fields: AssistantPreview; proposals?: never}
  | {policy: string; fields?: never; proposals: ProposalDraft[]}
  | {policy: null; fields?: never; proposals?: never}
);
type NativeReview = {
  fields: Exclude<AssistantProposal, {kind: 'todo'}>;
  binding: PersonalBinding;
  key: string;
  onSaved: () => void;
};
type Lookup = {kind: 'loading' | 'unavailable'} | {kind: 'ready' | 'stale'; value: AssistantStatus};
const empty = {kind: 'loading'} as const;
const todoDestination = workspaceHref('tasks');

function browserHref() {
  const {pathname, search, hash} = window.location;
  return pathname + search + hash;
}

function previewPolicy(status: AssistantStatus) {
  const {ownerId, spaceId} = status.binding;
  return status.mode ? JSON.stringify([ownerId, spaceId, status.mode, status.canDraftTodo, status.proposalKinds, status.configurationRevision]) : null;
}

function retainManualEdits(prepared: Prepared, policy: string | null): Prepared | null {
  if (prepared.policy === null || prepared.policy === policy) return prepared;
  const retainedEdits = [...prepared.retainedEdits];
  for (const {initial, fields} of prepared.proposals ?? []) {
    const edit: ManualEdit = {kind: fields.kind};
    if (fields.title !== initial.title) edit.title = fields.title;
    if (fields.body !== initial.body) edit.body = fields.body;
    if (fields.kind !== 'calendar' && initial.kind !== 'calendar' && fields.date !== initial.date) edit.date = fields.date;
    if (edit.title !== undefined || edit.body !== undefined || edit.date !== undefined) retainedEdits.push(edit);
  }
  return retainedEdits.length ? {draft: prepared.draft, policy: null, retainedEdits} : null;
}

export function WebAssistant({ownerId, children}: {ownerId: string; children: ReactNode}) {
  const path = usePathname();
  const search = useSearchParams().toString();
  const href = path + (search ? '?' + search : '');
  const router = useRouter();
  const sessionActive = useDeviceSessionActive();
  const allowedPath = !!ownerId && !(/^\/personal\/oauth(?:\/|$)/.test(path));
  const [requested, setRequested] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [status, setStatus] = useState<Lookup>(empty);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [native, setNative] = useState<NativeReview | null>(null);
  const continuation = useRef<TodoContinuation | null>(null);
  const [presentedTodo, setPresentedTodo] = useState<TodoContinuation | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const dialogId = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const floating = useRef<HTMLButtonElement>(null);
  const navigateToTodo = useRef<NavigateToTodo | null>(null);
  const reviewTodo = useRef<ReviewTodo | null>(null);
  const previewCall = useRef<AbortController | null>(null);
  const handoff = useRef(false);
  const shown = allowedPath && sessionActive && requested && !hidden && (!presentedTodo || href === todoDestination);
  const current = 'value' in status ? status.value : null;
  const stale = status.kind === 'stale';
  const text = current && draft?.spaceId === current.binding.spaceId ? draft.text : '';
  const policy = !stale && current ? previewPolicy(current) : null;
  const matchingDraft = text && prepared?.draft === draft ? prepared : null;
  const activePreview = policy && matchingDraft?.policy === policy ? matchingDraft : null;
  const preview = current?.canDraftTodo ? activePreview?.fields : null;
  const proposals = activePreview?.proposals;
  const shownProposals = presentedTodo && href === todoDestination && presentedTodo.draft === draft && presentedTodo.policy === policy
    ? proposals?.filter(item => item.id === presentedTodo.proposalId) : proposals;
  const retainedEdits = matchingDraft?.retainedEdits ?? [];
  const proposalKinds = current?.proposalKinds;
  const canPrepare = !!policy && (proposalKinds ? proposalKinds.length > 0 : current?.canDraftTodo === true);
  const nativeActive = allowedPath && sessionActive && !hidden;
  const nativeActiveRef = useRef(nativeActive);
  useLayoutEffect(() => { nativeActiveRef.current = nativeActive; }, [nativeActive]);
  const canUseTodoEditor = !stale && path === '/personal' && current?.canDraftTodo === true;
  const canContinueTodo = !stale && current?.canDraftTodo === true && !!current.configurationRevision &&
    (path === '/personal/schedule' || path === '/personal/journal');
  const [registerTodoNavigation] = useState(() => (navigate: NavigateToTodo) => {
    navigateToTodo.current = navigate;
    return () => {
      if (navigateToTodo.current === navigate) navigateToTodo.current = null;
    };
  });
  const [registerTodoReview] = useState(() => (review: ReviewTodo) => {
    reviewTodo.current = review;
    return () => {
      if (reviewTodo.current === review) reviewTodo.current = null;
    };
  });

  const resetRequest = useCallback(() => {
    previewCall.current?.abort();
    previewCall.current = null;
    setWorking(false);
    setError('');
    setStatus(empty);
  }, []);

  const clearContinuation = useCallback(() => {
    continuation.current = null;
    setPresentedTodo(null);
  }, []);

  const close = useCallback(() => {
    clearContinuation();
    setRequested(false);
    resetRequest();
  }, [clearContinuation, resetRequest]);

  const cancelContinuation = useCallback(() => {
    if (!continuation.current) return;
    handoff.current = true;
    close();
  }, [close]);

  useLayoutEffect(() => {
    // Cancel before the workspace can intercept and reverse a traversal.
    window.addEventListener('popstate', cancelContinuation, true);
    window.addEventListener('hashchange', cancelContinuation);
    return () => {
      window.removeEventListener('popstate', cancelContinuation, true);
      window.removeEventListener('hashchange', cancelContinuation);
    };
  }, [cancelContinuation]);

  useEffect(() => {
    const hide = () => {
      setHidden(true);
      resetRequest();
    };
    const reveal = () => {
      if (document.visibilityState !== 'hidden') setHidden(false);
    };
    const visibility = () => document.visibilityState === 'hidden' ? hide() : reveal();
    visibility();
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', reveal);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', reveal);
      document.removeEventListener('visibilitychange', visibility);
      previewCall.current?.abort();
    };
  }, [resetRequest]);

  useEffect(() => {
    if (allowedPath) return;
    setRequested(false);
    resetRequest();
  }, [allowedPath, resetRequest]);

  useEffect(() => {
    if (!sessionActive) resetRequest();
  }, [sessionActive, resetRequest]);

  useEffect(() => {
    if (!shown) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]);
    void getAssistantStatus(ownerId, signal).then(result => {
      if (controller.signal.aborted) return;
      if (result) {
        const nextPolicy = result.configurationRevision ? previewPolicy(result) : null;
        setDraft(previous => previous?.spaceId === result.binding.spaceId ? previous : null);
        const intent = continuation.current;
        if (intent && (intent.draft.spaceId !== result.binding.spaceId || intent.policy !== nextPolicy)) clearContinuation();
        setPrepared(previous => previous?.draft.spaceId === result.binding.spaceId
          ? retainManualEdits(previous, nextPolicy) : null);
        setStatus({kind: 'ready', value: result});
      } else setStatus({kind: 'unavailable'});
    }).catch(() => {
      if (!controller.signal.aborted) setStatus({kind: 'unavailable'});
    });
    return () => controller.abort();
  }, [clearContinuation, ownerId, shown]);

  useEffect(() => {
    if (shown && current) input.current?.focus({preventScroll: true});
  }, [shown, current]);

  useLayoutEffect(() => {
    const intent = continuation.current;
    if (!intent) return;
    const destination = browserHref();
    if (presentedTodo) {
      if (destination !== todoDestination) cancelContinuation();
      return;
    }
    if (destination === intent.from) return;
    if (destination !== todoDestination) {
      cancelContinuation();
      return;
    }
    trigger.current = floating.current;
    handoff.current = false;
    setPresentedTodo(intent);
    setRequested(true);
  }, [cancelContinuation, href, presentedTodo]);

  function invalidatePreview(value: AssistantStatus) {
    setPrepared(previous => previous?.draft === draft ? retainManualEdits(previous, null) : previous);
    setStatus({kind: 'stale', value});
    setError('模型配置已变化。原文已保留，请关闭后重新打开助手。');
  }

  async function prepare() {
    if (!current || !policy || !canPrepare || !draft || !text.trim() || previewCall.current) return;
    const controller = new AbortController();
    previewCall.current = controller;
    setWorking(true);
    setError('');
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)]);
      const result = proposalKinds
        ? await previewAssistantProposals(text, proposalKinds, current, signal)
        : await previewAssistantTodo(text, current, signal);
      if (signal.aborted) return;
      if (!result) setError('暂时无法生成草稿。原文已保留。');
      else setPrepared(previous => {
        const retainedEdits = previous?.draft === draft ? previous.retainedEdits : [];
        return Array.isArray(result)
          ? {draft, policy, retainedEdits, proposals: result.map((fields, id) => ({id, fields, initial: fields}))}
          : {draft, policy, retainedEdits, fields: result};
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof AssistantConfigurationChanged) invalidatePreview(current);
      else setError('暂时无法生成草稿。原文已保留。');
    } finally {
      if (previewCall.current === controller) {
        previewCall.current = null;
        setWorking(false);
      }
    }
  }

  function updateProposal(id: number, fields: AssistantProposal) {
    setPrepared(previous => previous?.proposals && previous.draft === draft
      ? {...previous, proposals: previous.proposals.map(value => value.id === id ? {...value, fields} : value)}
      : previous);
  }

  async function review(item?: ProposalDraft) {
    if (!current || stale || !text.trim() || working || previewCall.current) return;
    const proposal = item?.fields;
    if (item && (!proposals?.includes(item) || !proposalKinds?.includes(item.fields.kind))) return;
    if ((proposal || preview) && current.configurationRevision) {
      const controller = new AbortController();
      previewCall.current = controller;
      setWorking(true);
      setError('');
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]);
        const latest = await getAssistantStatus(ownerId, signal);
        if (signal.aborted) return;
        if (!latest || latest.binding.spaceId !== current.binding.spaceId) {
          setStatus({kind: 'unavailable'});
          if (latest) {
            setDraft(null);
            setPrepared(null);
          }
          return;
        }
        if (previewPolicy(latest) !== policy) {
          invalidatePreview(latest);
          return;
        }
      } catch {
        if (!controller.signal.aborted) setStatus({kind: 'unavailable'});
        return;
      } finally {
        if (previewCall.current === controller) {
          previewCall.current = null;
          setWorking(false);
        }
      }
    }
    const from = draft;
    function saved() {
      if (item) {
        setPrepared(previous => previous?.draft === from && previous.proposals
          ? {...previous, proposals: previous.proposals.filter(value => value.id !== item.id)} : previous);
      } else {
        setDraft(previous => previous === from ? null : previous);
        setPrepared(previous => previous?.draft === from ? null : previous);
      }
    }
    if (proposal && proposal.kind !== 'todo') {
      setNative({fields: proposal, binding: current.binding, onSaved: saved, key: crypto.randomUUID()});
    } else {
      if (!canUseTodoEditor || presentedTodo && (continuation.current !== presentedTodo ||
        item?.id !== presentedTodo.proposalId || browserHref() !== todoDestination)) return;
      const todo = proposal ?? preview;
      const fields: PersonalEditorFields = todo
        ? {title: todo.title, text: todo.body, date: todo.date ?? '', status: 'open'}
        : {title: text.split(/\r?\n/).find(line => line.trim())?.trim().slice(0, 240) ?? '', text, date: '', status: 'open'};
      if (!reviewTodo.current?.(fields, current.binding, trigger.current, saved)) {
        setError('待办表单暂不可用。原文已保留。');
        return;
      }
    }
    handoff.current = true;
    close();
  }

  function continueTodo(item: ProposalDraft) {
    if (!shown || !canContinueTodo || continuation.current || !draft || !policy || previewCall.current ||
      item.fields.kind !== 'todo' || !proposals?.includes(item)) return;
    continuation.current = {from: browserHref(), draft, policy, proposalId: item.id};
    if (!navigateToTodo.current?.(destination => router.push(destination, {scroll: false}))) {
      clearContinuation();
      setError('请先处理当前编辑或待核对的保存。待办建议已保留。');
      return;
    }
    handoff.current = true;
    setRequested(false);
    resetRequest();
  }

  function dismissNative() {
    setNative(null);
    requestAnimationFrame(() => {
      if (nativeActiveRef.current && document.visibilityState !== 'hidden' && trigger.current?.isConnected) trigger.current.focus({preventScroll: true});
    });
  }
  function nativeSaved() {
    native?.onSaved();
    dismissNative();
  }

  if (!allowedPath) return children;
  return <AssistantContext.Provider value={{dialogId, expanded: shown, floating, registerTodoReview, registerTodoNavigation,
    open: button => {
      if (native) return;
      clearContinuation();
      trigger.current = button;
      handoff.current = false;
      setRequested(true);
    },
  }}>
    {children}
    <AssistantButton position="floating"/>
    {native?.fields.kind === 'calendar' && <CalendarEditor compose={{...native, fields: native.fields, active: nativeActive, onDismiss: dismissNative, onSaved: nativeSaved}}/>}
    {native?.fields.kind === 'memo' && <MemoEditor type="journal" writeJournal composeThought
      thoughtPopup={{scope: JSON.stringify([native.binding.ownerId, native.binding.spaceId]), onDismiss: dismissNative,
        assistant: {active: nativeActive, fields: native.fields, key: native.key}}}
      onJournalSaved={nativeSaved}/>}
    <Dialog open={shown} onOpenChange={open => {if (!open) close();}}>
      <DialogContent id={dialogId} className={styles.dialog} data-lifeos-surface="personal" showCloseButton={false}
        onCloseAutoFocus={event => {
          event.preventDefault();
          if (sessionActive && !hidden && !handoff.current && trigger.current?.isConnected) trigger.current.focus({preventScroll: true});
        }}>
        <DialogHeader className={styles.heading}>
          <DialogTitle>网页助手</DialogTitle>
          <DialogDescription>{status.kind === 'loading' ? '核对当前空间…'
            : status.kind === 'unavailable' ? '暂时无法核对当前空间。关闭后可重试。'
            : stale ? '关闭后重新打开助手，核对当前模型配置。'
            : current?.mode === 'approved-live' ? `本次输入会发送给${proposalKinds ? ' OpenAI' : '已配置的 AI 服务'}。确认保存后才会写入记录。`
            : current?.mode === 'synthetic-sdk-test' ? '当前使用测试模型。'
            : 'AI 尚未连接。可以先记下文字。'}</DialogDescription>
        </DialogHeader>
        {current && <label className={styles.field}>输入内容
          <textarea ref={input} value={text} rows={4} maxLength={16384} placeholder="打字或使用键盘听写"
            onChange={event => {
              const next = event.target.value;
              if (next.includes('\0')) return;
              previewCall.current?.abort();
              previewCall.current = null;
              setWorking(false);
              setPrepared(null);
              clearContinuation();
              setError('');
              setDraft({spaceId: current.binding.spaceId, text: next});
            }}/>
        </label>}
        {preview && <section className={styles.preview} aria-label="待办草稿">
          <strong>{preview.title}</strong>
          {preview.body && <p>{preview.body}</p>}
          {preview.date && <time dateTime={preview.date}>{preview.date}</time>}
        </section>}
        {retainedEdits.length > 0 && <section className={styles.preview} aria-label="已保留的人工编辑">
          <p>先前建议已失效，已保留人工编辑的内容。</p>
          <details>
            <summary>查看保留的人工编辑</summary>
            {retainedEdits.map((edit, index) => <div key={index} role="group" aria-label={labels[edit.kind]}>
              <strong>{labels[edit.kind]}</strong>
              {edit.title !== undefined && <label className={styles.field}>标题<input value={edit.title} readOnly/></label>}
              {edit.body !== undefined && <label className={styles.field}>正文<textarea rows={2} value={edit.body} readOnly/></label>}
              {edit.date !== undefined && <label className={styles.field}>日期<input value={edit.date ?? '已清空'} readOnly/></label>}
            </div>)}
          </details>
        </section>}
        {shownProposals && <section className={styles.proposals} aria-label="记录建议">
          {shownProposals.length === 0 && <p role="status">当前没有待核对的建议。原文仍可编辑。</p>}
          {shownProposals.map(item => {
            const fields = item.fields;
            const {kind, title, body} = fields;
            const enabled = proposalKinds?.includes(kind);
            return <div key={item.id} role="group" aria-label={labels[kind]} className={styles.proposal}>
              <h3>{labels[kind]}</h3>
              {enabled ? <>
                <label className={styles.field}>标题<input value={title} maxLength={240} disabled={working}
                  onChange={event => updateProposal(item.id, {...fields, title: event.target.value})}/></label>
                <label className={styles.field}>正文<textarea rows={2} value={body} maxLength={16384} disabled={working}
                  onChange={event => updateProposal(item.id, {...fields, body: event.target.value})}/></label>
                {kind === 'calendar' ? <p>{fields.schedule?.kind === 'all-day'
                  ? `${fields.schedule.startDate} 至 ${fields.schedule.endDate}（结束日不含）`
                  : fields.schedule ? `${fields.schedule.startAt} → ${fields.schedule.endAt} · ${fields.schedule.timeZone}` : '未排期'}</p>
                  : <label className={styles.field}>{kind === 'todo' ? '到期日' : '记录日期'}
                    <input type="date" value={fields.date ?? ''} disabled={working} onChange={event =>
                      updateProposal(item.id, {...fields, date: event.target.value || null})}/></label>}
                {kind === 'todo' && !canUseTodoEditor
                  ? canContinueTodo
                    ? <Button type="button" variant="outline" disabled={working} onClick={() => continueTodo(item)}>前往事项核对</Button>
                    : <p>在事项页面重新打开助手即可继续核对。</p>
                  : <Button type="button" variant="outline" disabled={working} onClick={() => void review(item)}>核对{labels[kind]}</Button>}
              </> : <p>当前无权核对此建议。</p>}
            </div>;
          })}
        </section>}
        {working && <p role="status">正在处理助手请求…</p>}
        {error && <p role="alert">{error}</p>}
        <footer className={styles.actions}>
          <DialogClose asChild><Button type="button" variant="outline">关闭</Button></DialogClose>
          {canPrepare && !preview && !proposals && <Button type="button" onClick={() => void prepare()} disabled={!text.trim() || working}>{proposalKinds ? '发送并生成建议' : '发送并生成草稿'}</Button>}
          {canUseTodoEditor && !proposals && <Button type="button" variant={current?.mode && !preview ? 'ghost' : 'default'} onClick={() => void review()} disabled={!text.trim() || working}>核对待办</Button>}
        </footer>
      </DialogContent>
    </Dialog>
  </AssistantContext.Provider>;
}
