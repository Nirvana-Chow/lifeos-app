'use client';

import { useMemo, useState, type MouseEvent } from 'react';
import { Button } from '../ui-review/ui/button';
import cards from '../personal-media/gallery.module.css';
import panel from './history.module.css';
import styles from './gallery.module.css';
import type { JournalHistory, JournalListRow } from './history';

const pageSize = 24;
const allMonths = { month: '', limit: pageSize };

function monthOf(date: string | null) {
  return date?.slice(0, 7) ?? 'undated';
}

export function JournalGallery({ history, scope, onOpen }: {
  history?: JournalHistory<JournalListRow>;
  scope: string | null;
  onOpen: (event: MouseEvent<HTMLAnchorElement>, id: string) => void;
}) {
  const [filter, setFilter] = useState({ scope, ...allMonths });
  if (scope && filter.scope !== scope) setFilter({ scope, ...allMonths });
  const { month, limit } = filter.scope === scope ? filter : allMonths;
  const rows = useMemo(() => history?.rows
    .filter(row => row.occurredOn === null || row.occurredOn <= history.today)
    .toSorted((a, b) => (b.occurredOn ?? '').localeCompare(a.occurredOn ?? '') || b.id.localeCompare(a.id)) ?? [], [history]);

  if (!history) return null;
  const matches = month ? rows.filter(row => monthOf(row.occurredOn) === month) : rows;
  const months = [...new Set(rows.flatMap(row => row.occurredOn ? [monthOf(row.occurredOn)] : []))];
  if (month && month !== 'undated' && !months.includes(month)) months.unshift(month);

  return <section aria-labelledby="journal-gallery">
    <h3 id="journal-gallery">日记画廊</h3>
    {rows.length === 0 ? <p role="status">当前没有已核对的日记。</p> : <>
      <div className={styles.filter}>
        <label htmlFor="journal-gallery-month">记录月份</label>
        <select id="journal-gallery-month" value={month}
          onChange={event => setFilter({ scope, month: event.currentTarget.value, limit: pageSize })}>
          <option value="">全部月份</option>
          {months.map(value => <option key={value} value={value}>{value}</option>)}
          <option value="undated">日期未知</option>
        </select>
      </div>
      {matches.length === 0 ? <p role="status">当前筛选暂无日记。</p> : <ul className={cards.gallery} role="list" aria-label="日记卡片">
        {matches.slice(0, limit).map(row => <li className={cards.card} key={row.id}>
          <a href={row.href} className={styles.cardLink} onClick={event => onOpen(event, row.id)}>
            {row.occurredOn ? <time dateTime={row.occurredOn} className={panel.date}>{row.occurredOn}</time>
              : <span className={panel.date}>日期未知</span>}
            <strong>{row.title}</strong>
          </a>
        </li>)}
      </ul>}
      {limit < matches.length && <Button type="button" variant="outline" className={styles.more}
        onClick={() => setFilter({ scope, month, limit: limit + pageSize })}>显示更多日记</Button>}
    </>}
  </section>;
}
