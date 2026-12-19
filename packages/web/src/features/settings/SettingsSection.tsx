import type { ReactNode } from 'react';
import styles from './Settings.module.css';

/** A titled block of a settings page: a card with a heading, an optional lead and the content. */
export function Section({ id, title, lead, children }: { id: string; title: string; lead?: string; children: ReactNode }) {
  return (
    <section className={`card stack ${styles['section']}`} aria-labelledby={id}>
      <div className="stack-sm">
        <h2 id={id} className="h3">
          {title}
        </h2>
        {lead !== undefined && <p className="muted">{lead}</p>}
      </div>
      {children}
    </section>
  );
}
