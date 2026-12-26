import { useEffect, useRef, type ReactNode } from 'react';
import styles from './PageHeader.module.css';

let firstPageShown = false;

/**
 * The heading of a screen. It sets the document title, and after a navigation inside the app it takes focus, so that a
 * screen reader reads the new page from its start and a keyboard user continues from there (a single-page app has no
 * page load to do this).
 */
export function PageHeader({ title, lead, mark, actions, titleSuffix, below, compact = false }: { title: string; lead?: ReactNode; /** A short status beside the title. */ mark?: ReactNode; actions?: ReactNode; titleSuffix?: string; /** More below the lead, for what does not fit into a paragraph (a small form). */ below?: ReactNode; compact?: boolean }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = `${titleSuffix === undefined ? title : `${title} ${titleSuffix}`} – MARIE`;
  }, [title, titleSuffix]);
  useEffect(() => {
    if (firstPageShown) heading.current?.focus({ preventScroll: true });
    firstPageShown = true;
  }, []);
  return (
    <header className={`${styles['header']} ${compact ? styles['compact'] : ''}`}>
      <div className={styles['text']}>
        <div className={`cluster ${styles['title']}`}>
          <h1 ref={heading} tabIndex={-1} className="page-title">
            {title}
          </h1>
          {mark}
        </div>
        {lead !== undefined && <p className="muted">{lead}</p>}
        {below}
      </div>
      {actions !== undefined && <div className="cluster">{actions}</div>}
    </header>
  );
}
