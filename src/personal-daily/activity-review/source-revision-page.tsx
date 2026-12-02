'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useOwnerPageVerification } from '../../personal-candidate/privacy';
import { Button } from '../../ui-review/ui/button';
import { readActivitySource, type activitySourceLocation } from './source-revision';

const messages = {
  unavailable: '来源修订不可用。',
  'outside-history': '所选修订超出本次可读取的历史范围。',
  unknown: '暂时无法核对来源修订。',
};

export function ActivitySourceRevisionPage({ pin, returnHref }: ReturnType<typeof activitySourceLocation>) {
  const verified = useOwnerPageVerification();
  const [result, setResult] = useState<{ pin: NonNullable<typeof pin>; value: Awaited<ReturnType<typeof readActivitySource>> } | null>(null);
  const [retrying, setRetrying] = useState(false);
  const retry = useRef<(() => void) | null>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const focusAfterRetry = useRef(false);

  useEffect(() => {
    if (!verified || !pin) {
      setResult(null);
      setRetrying(false);
      return;
    }
    const source = pin;
    let controller: AbortController | undefined;
    let canRetry = false;
    function hide() {
      controller?.abort();
      controller = undefined;
      canRetry = false;
      focusAfterRetry.current = false;
      setResult(null);
      setRetrying(false);
    }
    function verify(manual = false) {
      if (controller || document.visibilityState === 'hidden' || (manual && !canRetry)) return;
      if (manual) setRetrying(true);
      const request = new AbortController();
      controller = request;
      void readActivitySource(source, request.signal).then(value => {
        if (request.signal.aborted) return;
        controller = undefined;
        canRetry = value.state === 'unknown';
        focusAfterRetry.current = manual && value.state === 'ready' && document.activeElement === retryButton.current;
        setResult({pin: source, value});
        setRetrying(false);
      });
    }
    function recheck() {
      hide();
      verify();
    }
    retry.current = () => verify(true);
    recheck();
    document.addEventListener('visibilitychange', recheck);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', recheck);
    return () => {
      retry.current = null;
      controller?.abort();
      document.removeEventListener('visibilitychange', recheck);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', recheck);
    };
  }, [pin, verified]);

  const visible = verified && result?.pin === pin ? result.value : null;
  useEffect(() => {
    if (visible?.state === 'ready' && focusAfterRetry.current) {
      focusAfterRetry.current = false;
      title.current?.focus();
    }
  }, [visible]);

  return <section aria-labelledby="activity-source-heading" className="mx-auto max-w-prose space-y-4 break-words">
    <Button asChild variant="outline"><Link href={returnHref} replace prefetch={false}>关闭来源并返回每日活动</Link></Button>
    <h1 id="activity-source-heading" className="text-2xl font-semibold">来源修订</h1>
    {!pin ? <p role="status">来源链接无效。</p>
      : !visible ? <p role="status">正在核对来源修订…</p>
      : visible.state !== 'ready' ? <>
        <p role="status">{retrying ? '正在重新核对来源修订…' : messages[visible.state]}</p>
        {visible.state === 'unknown' && <Button ref={retryButton} type="button" variant="outline"
          aria-disabled={retrying || undefined} onClick={() => retry.current?.()}>重新读取来源修订</Button>}
      </>
      : <article aria-label="所选修订" className="space-y-3">
        <p>修订 {visible.revision} · {visible.occurredOn ?? '日期未知'}</p>
        {visible.currentRevision !== visible.revision && <p>当前已更新到修订 {visible.currentRevision}。</p>}
        <h2 ref={title} tabIndex={-1} className="text-lg font-semibold">{visible.title}</h2>
        <p className="whitespace-pre-wrap">{visible.text || '这条记录没有正文。'}</p>
      </article>}
  </section>;
}
