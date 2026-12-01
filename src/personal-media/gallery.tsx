'use client';

import {BookOpen, Camera, Clapperboard, Library, Music2, Tv, type LucideIcon} from 'lucide-react';
import {useId} from 'react';
import {Button} from '../ui-review/ui/button';
import {mediaKindLabels, mediaProgressLabel, mediaStateLabels, type MediaEntry} from './projection';
import styles from './gallery.module.css';

const kinds = new Map<string, {icon: LucideIcon; label: string}>([
  ['book', {icon: BookOpen, label: mediaKindLabels.book}],
  ['film', {icon: Clapperboard, label: mediaKindLabels.film}],
  ['series', {icon: Tv, label: mediaKindLabels.series}],
  ['music', {icon: Music2, label: '音乐'}],
  ['photography', {icon: Camera, label: '摄影'}],
]);
const otherKind = {icon: Library, label: '作品'};

function sourceHref(value: string | null) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password ? value : null;
  } catch {
    return null;
  }
}

export function MediaGallery({records, onOpenRecord}: {
  records: readonly MediaEntry[];
  onOpenRecord: (id: string, trigger: HTMLButtonElement) => void;
}) {
  const galleryId = useId();

  return <section aria-label="兴趣画廊">
    {records.length === 0 ? <p className={styles.empty}>暂无可显示的作品。</p> :
      <ul className={styles.gallery} role="list" aria-label="作品">
        {records.map(({id, fields: {title, personal}}) => {
          const {icon: Icon, label} = kinds.get(personal.mediaKind) ?? otherKind;
          const source = sourceHref(personal.external.url);
          const progress = mediaProgressLabel(personal);
          const creators = personal.creators.join(' / ');
          const status = mediaStateLabels[personal.state];
          const descriptionId = `${galleryId}-${id}`;
          return <li className={styles.card} key={id}>
            <Button type="button" variant="ghost" className={styles.open}
              aria-label={`打开作品：${title}`} aria-describedby={descriptionId}
              onClick={event => onOpenRecord(id, event.currentTarget)}>
              <span className={styles.cover} data-kind={personal.mediaKind} aria-hidden="true">
                <Icon className="size-8" />
              </span>
              <span className={styles.details}>
                <span className={styles.metadata}><span>{label}</span><span>{status}</span></span>
                <strong className={styles.title}>{title}</strong>
                {creators && <span className={styles.metadata}>{creators}</span>}
                {progress && <span className={styles.metadata}>{progress}</span>}
              </span>
            </Button>
            <span id={descriptionId} hidden>{[label, status, creators, progress].filter(Boolean).join('，')}</span>
            {source && <a className={styles.source} href={source} target="_blank" rel="noopener noreferrer"
              aria-label={`查看来源：${title}（在新标签页打开）`}>查看来源</a>}
          </li>;
        })}
      </ul>}
  </section>;
}
