import { Link } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { callCommand } from '../../api/client';
import { useCommandQuery, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { Icon } from '../../ui/Icon';
import { PageHeader } from '../../ui/PageHeader';
import { shownGroups, type SettingsRow } from './settingsRows';
import styles from './Settings.module.css';

function RowBody({ row, value }: { row: SettingsRow; value?: string | undefined }) {
  const { t } = useI18n();
  return (
    <>
      <span className={styles['rowIcon']}>
        <Icon name={row.icon} size={20} />
      </span>
      <span className={styles['rowText']}>
        <span className={styles['rowTitle']}>{t(row.title)}</span>
        <span className={styles['rowDescription']}>{t(row.description)}</span>
      </span>
      {value !== undefined && <span className={styles['rowValue']}>{value}</span>}
    </>
  );
}

/** A row that leads to a page: the whole row is the link. */
function LinkRow({ row, value }: { row: SettingsRow; value?: string | undefined }) {
  return (
    <li className={styles['row']}>
      <Link to={row.to ?? '/settings'} className={styles['rowLink']} data-testid={row.testId}>
        <RowBody row={row} value={value} />
        <span className={styles['chevron']}>
          <Icon name="chevronRight" size={18} />
        </span>
      </Link>
    </li>
  );
}

/** The set-up list of the overview, shown again after it was dismissed (ADR-0033, section 2): a row with a button, not a link. */
function SetupRow({ row }: { row: SettingsRow }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const show = useMutation({
    mutationFn: () => callCommand('setup.set_list_dismissed', { dismissed: false }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['command'] }),
  });
  return (
    <li className={styles['row']} data-testid={row.testId}>
      <div className={styles['rowStatic']}>
        <RowBody row={row} />
        <button type="button" className="btn btn-sm" disabled={show.isPending} onClick={() => show.mutate()}>
          {t('setup.settings.show')}
        </button>
      </div>
      {show.error !== null && (
        <div className={styles['rowError']}>
          <ErrorNotice error={show.error} />
        </div>
      )}
    </li>
  );
}

/** The settings: groups of rows, each leading to its own page, with a search over all of them. */
export function SettingsPage() {
  const { t } = useI18n();
  const session = useSession();
  const canSetup = session.scopes.includes('setup:write');
  const setup = useCommandQuery('setup.get', {}, { staleTime: 0, enabled: canSetup });
  const [query, setQuery] = useState('');
  const searchId = useId();
  const groups = shownGroups({ scopes: session.scopes, setupDismissed: canSetup && setup.data?.listDismissed === true, query, text: t });
  const count = groups.reduce((sum, entry) => sum + entry.rows.length, 0);
  const searching = query.trim() !== '';
  return (
    <>
      <PageHeader title={t('settings.title')} lead={t('settings.lead')} />
      <div className={styles['hub']}>
        <div className={styles['search']} role="search">
          <label htmlFor={searchId} className="visually-hidden">
            {t('hub.search.label')}
          </label>
          <span className={styles['searchIcon']}>
            <Icon name="search" size={18} />
          </span>
          <input
            id={searchId}
            className={`input ${styles['searchInput']}`}
            type="search"
            autoComplete="off"
            value={query}
            placeholder={t('hub.search.label')}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query !== '') {
                event.preventDefault();
                setQuery('');
              }
            }}
          />
          {query !== '' && (
            <button
              type="button"
              className={styles['searchClear']}
              aria-label={t('hub.search.clear')}
              onClick={() => {
                setQuery('');
                document.getElementById(searchId)?.focus();
              }}
            >
              <span aria-hidden="true">×</span>
            </button>
          )}
        </div>
        <p role="status" className="visually-hidden">
          {searching ? t('hub.search.count', { count }) : ''}
        </p>
        {searching && count === 0 && <p className="muted">{t('hub.search.none', { query: query.trim() })}</p>}
        {groups.map(({ group, rows }) => (
          <section key={group} className={styles['group']} aria-labelledby={`settings-group-${group}`}>
            <h2 id={`settings-group-${group}`} className={styles['groupTitle']}>
              {t(`hub.group.${group}`)}
            </h2>
            <ul className={styles['rows']}>
              {rows.map((row) => (row.kind === 'setup' ? <SetupRow key={row.id} row={row} /> : <LinkRow key={row.id} row={row} value={row.id === 'account' ? session.user.displayName : undefined} />))}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}
