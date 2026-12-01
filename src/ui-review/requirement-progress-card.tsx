'use client';

import {useEffect, useState} from 'react';
import {Button} from './ui/button';
import {readRequirementsSnapshot} from '../requirements-candidate/client.ts';
import type {RequirementItem} from '../requirements-candidate/service.ts';
import {formatDeliveryTime, requirementDelivery, requirementIsComplete} from './requirements-delivery.ts';
import styles from './requirement-progress-card.module.css';

function summarize(items: RequirementItem[], observedAt: string) {
  let completed = 0;
  for (const {requirement} of items) {
    if (requirementIsComplete(requirement, requirementDelivery(requirement))) completed++;
  }
  return {total:items.length, completed, pending:items.length-completed, observedAt};
}

export function RequirementProgressCard({scope, onOpen}: {scope: string; onOpen: () => void}) {
  const [reading, setReading] = useState<{scope:string; summary:ReturnType<typeof summarize>|null} | null>(null);
  const summary = reading?.scope===scope ? reading.summary : null;

  useEffect(() => {
    let request: AbortController | undefined;
    async function refresh() {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      const {signal} = controller;
      const options = {credentials:'same-origin', cache:'no-store', signal} as const;
      let next:ReturnType<typeof summarize>|null = null;
      try {
        const status = await fetch('/api/platform/personal/status', options);
        if (!status.ok) return;
        const binding = await status.json();
        if (binding.requirementsEnabled !== true || JSON.stringify([binding.ownerId, binding.spaceId]) !== scope) return;
        const response = await fetch('/api/platform/personal/requirements/snapshot', options);
        if (!response.ok) return;
        const snapshot = readRequirementsSnapshot(await response.json());
        const observedAt = typeof snapshot.observedAt === 'string' && Number.isFinite(Date.parse(snapshot.observedAt))
          ? snapshot.observedAt : '';
        next = summarize(snapshot.items, observedAt);
      } catch {
        // Incomplete or unavailable reads leave the counters unknown.
      } finally {
        if (!signal.aborted) setReading({scope,summary:next});
      }
    }
    void refresh();
    window.addEventListener('focus', refresh);
    return () => { request?.abort(); window.removeEventListener('focus', refresh); };
  }, [scope]);

  return <section className={`lo-panel ${styles.card}`} aria-label="需求进度">
    <div className="lo-panel-heading">
      <h2>需求进度</h2>
      <Button variant="ghost" data-workspace-nav onClick={onOpen}>
        查看需求
      </Button>
    </div>
    {summary ? <>
      <dl className={styles.counts} aria-label="需求统计">
        <div><dt>总需求</dt><dd>{summary.total}</dd></div>
        <div><dt>已完成</dt><dd>{summary.completed}</dd></div>
        <div><dt>未完成</dt><dd>{summary.pending}</dd></div>
      </dl>
      {summary.observedAt && <p className={styles.date}>
        读取于 <time dateTime={summary.observedAt}>{formatDeliveryTime(summary.observedAt)}</time>（北京时间）
      </p>}
    </> : <p className="lo-empty-compact" role="status">{reading?.scope!==scope ? '正在读取需求进度…' : '需求进度暂不可用'}</p>}
  </section>;
}
