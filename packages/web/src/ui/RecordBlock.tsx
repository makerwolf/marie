import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';
import styles from './RecordBlock.module.css';

export interface RecordBlockProps {
  readonly icon: IconName;
  readonly title: ReactNode;
  readonly titleId: string;
  /** The note's sign beside the page title leads to a heading that is marked with this (`NoteJump`). */
  readonly noteHeading?: boolean;
  /** The one button of the block, at the right end of its head. */
  readonly action?: ReactNode;
  readonly testId: string;
  /** Without content the block is its head alone. */
  readonly children?: ReactNode;
}

/** What people add beside a record (its note, the inquiries about it): a box with a head of its own, so that each is seen as one thing. */
export function RecordBlock({ icon, title, titleId, noteHeading = false, action, testId, children }: RecordBlockProps) {
  return (
    <section className={styles['block']} aria-labelledby={titleId} data-testid={testId}>
      <div className={styles['head']}>
        <span className={styles['icon']}>
          <Icon name={icon} size={18} />
        </span>
        <h2 id={titleId} className={styles['title']} tabIndex={-1} {...(noteHeading && { 'data-note-heading': true })}>
          {title}
        </h2>
        {action}
      </div>
      <div className={styles['body']}>{children}</div>
    </section>
  );
}
