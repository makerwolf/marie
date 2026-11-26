import { useEffect, useRef, type ReactNode } from 'react';
import { useI18n } from '../../i18n';
import { LanguageSelect, ThemeSelect } from '../../ui/Preferences';
import { Mark } from '../../ui/Mark';
import styles from './Auth.module.css';

/** The frame of the pages outside the app shell: sign-in, first-run setup, first organization settings. */
export function AuthPage({ title, lead, children }: { title: string; lead?: string; children: ReactNode }) {
  const { t } = useI18n();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = `${title} – MARIE`;
  }, [title]);
  // A step change replaces the content: focus moves to the heading so the new step is read from its start.
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [title]);
  return (
    <div className={styles['page']}>
      <a className="skip-link" href="#main">
        {t('shell.skip')}
      </a>
      <header className={styles['brand']}>
        <Mark />
        <span>MARIE</span>
        <div className={styles['tools']}>
          <LanguageSelect hideLabel />
          <ThemeSelect hideLabel />
        </div>
      </header>
      <main id="main" className={styles['panel']}>
        <h1 ref={heading} tabIndex={-1} className="page-title">
          {title}
        </h1>
        {lead !== undefined && <p className={styles['lead']}>{lead}</p>}
        {children}
      </main>
    </div>
  );
}
