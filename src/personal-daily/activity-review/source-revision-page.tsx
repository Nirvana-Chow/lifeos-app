'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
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
  const [result, setResult] = useState<Awaited<ReturnType<typeof readActivitySource>> | null>(null);

  useEffect(() => {
    if (!verified || !pin) {
      setResult(null);
      return;
    }
    let controller: AbortController | undefined;
    function hide() {
      controller?.abort();
      setResult(null);
    }
    function verify() {
      hide();
      if (!pin || document.visibilityState === 'hidden') return;
      const request = new AbortController();
      controller = request;
      void readActivitySource(pin, request.signal).then(value => {
        if (!request.signal.aborted) setResult(value);
      });
    }
    verify();
    document.addEventListener('visibilitychange', verify);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', verify);
    return () => {
      controller?.abort();
      document.removeEventListener('visibilitychange', verify);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', verify);
    };
  }, [pin, verified]);

  const visible = verified ? result : null;
  return <section aria-labelledby="activity-source-heading" className="mx-auto max-w-prose space-y-4 break-words">
    <Button asChild variant="outline"><Link href={returnHref} replace prefetch={false}>关闭来源并返回每日活动</Link></Button>
    <h1 id="activity-source-heading" className="text-2xl font-semibold">来源修订</h1>
    {!pin ? <p role="status">来源链接无效。</p>
      : !visible ? <p role="status">正在核对来源修订…</p>
      : visible.state !== 'ready' ? <p role="status">{messages[visible.state]}</p>
      : <article aria-label="所选修订" className="space-y-3">
        <p>修订 {visible.revision} · {visible.occurredOn ?? '日期未知'}</p>
        {visible.currentRevision !== visible.revision && <p>当前已更新到修订 {visible.currentRevision}。</p>}
        <h2 className="text-lg font-semibold">{visible.title}</h2>
        <p className="whitespace-pre-wrap">{visible.text || '这条记录没有正文。'}</p>
      </article>}
  </section>;
}
