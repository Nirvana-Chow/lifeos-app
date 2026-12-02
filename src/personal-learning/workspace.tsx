'use client';

import {useEffect, useRef, useState} from 'react';
import {Button} from '../ui-review/ui/button';
import {Input} from '../ui-review/ui/input';
import {useOwnerPageVerification} from '../personal-candidate/privacy';
import type {CardView, Command, Receipt, Review, Snapshot} from './domain';
import {commandOf} from './command';
import {clearPending, readPending, retainPending, type Pending} from './pending';
import styles from './workspace.module.css';

const endpoint = '/personal/learning/data';
type Data = Snapshot & {writable: boolean; scope: string};
const labels = {again:'再练', recalled:'记得'};
const reviewTime = new Intl.DateTimeFormat('zh-CN', {dateStyle:'medium', timeStyle:'short'});
class RequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

async function load<T>(path = '', request?: RequestInit): Promise<T> {
  const result = await fetch(endpoint + path, {cache:'no-store', ...request});
  const data = await result.json();
  if (!result.ok) throw new RequestError(result.status, data.error?.code, data.error?.message ?? '读取失败。');
  return data;
}

export function LearningWorkspace() {
  const verified = useOwnerPageVerification();
  const [view, setView] = useState<Data | null>(null);
  const [busy, setBusy] = useState(true);
  const [recheck, setRecheck] = useState(0);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [front, setFront] = useState('');
  const [back, setBack] = useState('');
  const [revealed, setRevealed] = useState<string | null>(null);
  const epoch = useRef(0);
  const writing = useRef(false);

  useEffect(() => {
    let controller: AbortController;
    function refresh() {
      controller?.abort();
      const id = ++epoch.current;
      setView(null);setRevealed(null);setPending(null);setNotice('');setBusy(true);setError('');
      setFront('');setBack('');
      if (verified !== true || document.visibilityState !== 'visible') return;
      controller = new AbortController();
      void load<Data>('', {signal:controller.signal}).then(data => {
        if (id !== epoch.current) return;
        const original = data.writable ? readPending(sessionStorage,data.scope) : null;
        setView(data);
        if (original) {
          setPending(original);
          setError('保存结果尚未确认。可在当前页面重试原请求。');
        }
      }).catch(reason => {
        if (id === epoch.current) setError(reason.message);
      }).finally(() => {
        if (id === epoch.current) setBusy(false);
      });
    }
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {epoch.current++;controller?.abort();document.removeEventListener('visibilitychange', refresh);};
  }, [verified,recheck]);

  async function send(command: Command, retained?: Pending) {
    if (verified !== true || !view?.writable || busy || writing.current || (pending && !retained)) return;
    const id = epoch.current;
    let original: Pending;
    try {
      const validated = retained?.command ?? commandOf(command);
      original = retained ?? {command:validated, body:JSON.stringify(validated), key:'learning-'+crypto.randomUUID(), scope:view.scope};
    } catch {
      setNotice('');
      setError('请核对词卡或复习内容。');
      return;
    }
    if (original.scope !== view.scope) return;
    try {
      retainPending(sessionStorage,original);
    } catch {
      setError('无法安全保留本次请求，请重新核对词卡权限。');
      setView(null);
      return;
    }
    writing.current = true;setBusy(true);setError('');setNotice('');
    try {
      const receipt = await load<Receipt>('', {
        method:'POST', headers:{'content-type':'application/json', 'idempotency-key':original.key, 'x-learning-scope':original.scope},
        body:original.body,
      });
      if (id !== epoch.current) return;
      const query = new URLSearchParams({card:receipt.cardId});
      if (receipt.kind === 'review') query.set('review', receipt.id);
      const proof = await load<CardView & {review: Review | null; scope: string}>('?'+query);
      if (proof.scope !== original.scope) throw new RequestError(403, 'LEARNING_ACCESS_CHANGED', '词卡权限已变化。');
      if (proof.card.id !== receipt.cardId ||
          (command.kind === 'review' ? receipt.kind !== 'review' || receipt.cardId !== command.cardId ||
            proof.review?.id !== receipt.id || proof.review.rating !== command.rating ||
            proof.review.previousId !== command.previousId || proof.review.cardRevision !== command.cardRevision :
            receipt.kind !== 'card' || receipt.id !== proof.card.id ||
            proof.card.front !== command.front.trim() || proof.card.back !== command.back.trim())) {
        throw new Error('保存回执与独立读取不一致。');
      }
      const next = await load<Data>();
      if (id !== epoch.current) return;
      if (next.scope !== original.scope) throw new RequestError(403, 'LEARNING_ACCESS_CHANGED', '词卡权限已变化。');
      const current = next.cards.find(item => item.card.id === receipt.cardId);
      if (!current || (receipt.kind === 'review' && !current.history.some(item => item.id === receipt.id))) {
        throw new Error('复习投影尚未核对。');
      }
      if (!clearPending(sessionStorage,original)) throw new Error('词卡请求仍待确认。');
      setView(next);setPending(null);setRevealed(null);
      if (command.kind === 'create') {setFront('');setBack('');}
      setNotice(command.kind === 'create' ? '词卡已保存。' : '复习已保存。');
    } catch (reason) {
      if (id !== epoch.current) return;
      if (reason instanceof RequestError && [401,403].includes(reason.status)) {
        // Authorization can change after commit. Keep the exact command concealed until this scope is verified.
        setView(null);setPending(null);setRevealed(null);setFront('');setBack('');
        setError('请重新验证词卡访问权限。');
      } else if (reason instanceof RequestError && reason.status === 409 &&
          reason.code === 'LEARNING_REVISION_CONFLICT' && clearPending(sessionStorage,original)) {
        // This conflict is returned only after the serialized scoped receipt lookup found no prior commit.
        setPending(null);
        setError('复习记录已更新，请重新读取。');
        setRevealed(null);
        try {
          const next = await load<Data>();
          if (id === epoch.current) setView(next.scope === original.scope ? next : null);
        } catch {
          if (id === epoch.current) setView(null);
        }
      } else if (!retained && reason instanceof RequestError && reason.status === 400 && clearPending(sessionStorage,original)) {
        setError(reason.message);
      } else {
        setPending(original);setError('保存结果尚未确认。可在当前页面重试原请求。');
      }
    } finally {
      writing.current = false;
      if (id === epoch.current) setBusy(false);
    }
  }

  if (verified !== true) return null;
  const remainingCards = new Map(view?.cards.map(item => [item.card.id, item]));
  const dueCards = (view?.dueCardIds ?? []).flatMap(id => {
    const item = remainingCards.get(id);
    if (!item) return [];
    remainingCards.delete(id);
    return [item];
  });
  const otherCards = [...remainingCards.values()].sort((a,b)=>a.card.id.localeCompare(b.card.id));

  function renderCard({card, history, schedule}: CardView) {
    const latest = history.at(-1);
    const reviewing = revealed === card.id;
    return <article key={card.id} aria-label={card.front}>
      <h3>{card.front}</h3>
      {latest && schedule ? <>
        <p>最近复习：{labels[latest.rating]} · <time dateTime={latest.reviewedAt}>{reviewTime.format(new Date(latest.reviewedAt))}</time></p>
        <p>下次到期 <time dateTime={schedule.nextDueAt}>{reviewTime.format(new Date(schedule.nextDueAt))}</time></p>
      </> : <p>掌握度未知 · 尚未复习</p>}
      <div className={styles.actions}>
        {reviewing ? <>
          <p>{card.back}</p>
          {view?.writable && (['again','recalled'] as const).map(rating=><Button key={rating} type="button" variant="outline"
            disabled={busy||!!pending} onClick={()=>void send({kind:'review',confirmed:true,cardId:card.id,
              cardRevision:card.revision,previousId:latest?.id??null,rating})}>{labels[rating]}</Button>)}
        </> : <Button type="button" disabled={busy||!!pending} variant="outline"
          onClick={()=>setRevealed(card.id)}>{view?.writable ? '查看释义并复习' : '查看释义'}</Button>}
      </div>
      {history.length > 0 && <details><summary>复习历史（{history.length}）</summary>
        <ol className={styles.history}>{[...history].reverse().map(review=><li key={review.id}>
          {labels[review.rating]} · <time dateTime={review.reviewedAt}>{reviewTime.format(new Date(review.reviewedAt))}</time>
        </li>)}</ol>
      </details>}
    </article>;
  }

  return <div className={styles.workspace}>
    {busy && !view && <p role="status">正在读取词卡…</p>}
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!view && !busy && error && <div><Button type="button" variant="outline"
      onClick={()=>setRecheck(value=>value+1)}>重新核对词卡权限</Button></div>}
    {pending && <div><Button type="button" variant="outline" disabled={busy}
      onClick={()=>void send(pending.command,pending)}>重试原请求</Button></div>}
    {view && <>
      <section className={styles.section} aria-label="到期复习">
        <h2>到期复习</h2>
        {dueCards.length ? <div className={styles.cards}>{dueCards.map(renderCard)}</div> : <p>没有到期的词卡。</p>}
      </section>
      {view.writable && <form className={styles.section}
        onSubmit={event=>{event.preventDefault();void send({kind:'create',confirmed:true,front,back});}}>
        <h2>新建词卡</h2>
        <label>词条<Input value={front} onChange={event=>setFront(event.target.value)} maxLength={240} required disabled={busy||!!pending}/></label>
        <label>释义<textarea value={back} onChange={event=>setBack(event.target.value)} maxLength={4000} required disabled={busy||!!pending}/></label>
        <div><Button disabled={busy||!!pending}>创建词卡</Button></div>
      </form>}
      {(otherCards.length > 0 || view.cards.length === 0) && <section className={styles.section} aria-label="其他词卡">
        <h2>其他词卡</h2>
        {otherCards.length ? <div className={styles.cards}>{otherCards.map(renderCard)}</div> : <p>还没有词卡。</p>}
      </section>}
    </>}
  </div>;
}
