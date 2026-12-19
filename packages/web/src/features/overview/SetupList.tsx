import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { BACKUP_STATUS_KEY, backupApi, type BackupStatus } from '../../api/backup';
import { callCommand, type CommandOutput } from '../../api/client';
import { useCan, useCommandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { TaxProfileLink } from '../start/SetupNotice';
import styles from './Overview.module.css';

type Setup = CommandOutput<'setup.get'>;

interface Item {
  readonly id: string;
  readonly label: string;
  readonly done: boolean;
  readonly state: string;
  readonly action: ReactNode;
}

/** The answer to the first question, for a person who skipped it. With a tax profile there is no first form to lead to: the two answers are given here. */
function OriginActions({ setup }: { setup: Setup }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const navigate = useNavigate();
  const canWrite = useCan('setup:write');
  const answer = useMutation({
    mutationFn: (origin: 'sevdesk' | 'new') => callCommand('setup.set_origin', { origin }),
    onSuccess: async (_result, origin) => {
      await client.invalidateQueries({ queryKey: ['command'] });
      if (origin === 'sevdesk') await navigate({ to: '/settings/import' });
    },
  });
  if (!setup.taxProfile) return <Link to="/start">{t('setup.item.origin.link')}</Link>;
  if (!canWrite) return null;
  return (
    <span className={styles['setupActions']}>
      <button type="button" className="btn btn-sm" disabled={answer.isPending} onClick={() => answer.mutate('sevdesk')}>
        {t('setup.item.origin.sevdesk')}
      </button>
      <button type="button" className="btn btn-sm" disabled={answer.isPending} onClick={() => answer.mutate('new')}>
        {t('setup.item.origin.new')}
      </button>
      {answer.error !== null && <ErrorNotice error={answer.error} />}
    </span>
  );
}

/** What the list shows, in order. An item whose value is null (the caller may not see it) is left out. */
export function setupItems(setup: Setup, t: ReturnType<typeof useI18n>['t'], backup?: BackupStatus): readonly Item[] {
  const { items } = setup;
  const done = (yes: boolean) => (yes ? t('setup.state.done') : t('setup.state.open'));
  const result: Item[] = [];
  result.push({
    id: 'origin',
    label: t('setup.item.origin'),
    done: setup.origin !== null,
    state: setup.origin === null ? t('setup.state.open') : setup.origin === 'sevdesk' ? t('setup.item.origin.state.sevdesk') : t('setup.item.origin.state.new'),
    action: setup.origin === null ? <OriginActions setup={setup} /> : null,
  });
  result.push({
    id: 'taxProfile',
    label: t('setup.item.taxProfile'),
    done: setup.taxProfile,
    state: done(setup.taxProfile),
    action: setup.taxProfile ? null : <TaxProfileLink origin={setup.origin} />,
  });
  if (items.company !== null) {
    result.push({ id: 'company', label: t('setup.item.company'), done: items.company, state: done(items.company), action: items.company ? null : <Link to="/settings/company">{t('setup.link.company')}</Link> });
  }
  if (setup.origin === 'sevdesk' && items.importCompleted !== null) {
    result.push({ id: 'import', label: t('setup.item.import'), done: items.importCompleted, state: done(items.importCompleted), action: items.importCompleted ? null : <Link to="/settings/import">{t('setup.link.import')}</Link> });
  }
  if (items.bankAccounts !== null) {
    const has = items.bankAccounts > 0;
    result.push({ id: 'bankAccount', label: t('setup.item.bankAccount'), done: has, state: done(has), action: has ? null : <Link to="/settings/bank-accounts">{t('setup.link.bankAccount')}</Link> });
  }
  if (items.bankFetchKey !== null) {
    const connected = (items.bankConnections ?? 0) > 0;
    result.push({
      id: 'bankFetch',
      label: t('setup.item.bankFetch'),
      done: connected,
      state: connected ? t('setup.item.bankFetch.state.connected') : items.bankFetchKey ? t('setup.item.bankFetch.state.key') : t('setup.item.bankFetch.state.open'),
      action: connected ? null : items.bankFetchKey ? <Link to="/settings/bank-accounts">{t('setup.link.bankConnect')}</Link> : <Link to="/settings/bank-fetch">{t('setup.link.bankFetch')}</Link>,
    });
  }
  if (items.mail !== null) {
    result.push({ id: 'mail', label: t('setup.item.mail'), done: items.mail, state: done(items.mail), action: items.mail ? null : <Link to="/settings/mail">{t('setup.link.mail')}</Link> });
  }
  if (backup?.isInstallationOwner === true) {
    result.push({
      id: 'backupKey',
      label: t('setup.item.backup'),
      done: backup.keySet && backup.sheetOutdated !== true,
      state: backup.sheetOutdated === true ? t('setup.item.backup.state.outdated') : backup.keySet ? t('setup.state.done') : t('setup.item.backup.state.open'),
      action: backup.keySet && backup.sheetOutdated !== true ? null : <Link to="/settings/backup">{backup.keySet ? t('setup.link.backup.outdated') : t('setup.link.backup')}</Link>,
    });
  }
  return result;
}

/** The set-up list (ADR-0033, section 2): shown while it is not dismissed and something it shows is open. */
export function SetupList() {
  const { t } = useI18n();
  const client = useQueryClient();
  const canWrite = useCan('setup:write');
  const setup = useCommandQuery('setup.get', {}, { staleTime: 0 });
  const dismiss = useMutation({
    mutationFn: () => callCommand('setup.set_list_dismissed', { dismissed: true }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['command'] }),
  });
  // Only the installation owner sees the item; a failed read leaves it out.
  const backup = useQuery({ queryKey: BACKUP_STATUS_KEY, queryFn: ({ signal }) => backupApi.status(signal), staleTime: 0, retry: false });
  // A failed read only leaves the list out: the rest of the overview does not depend on it.
  // A sheet that no longer fits matters more than a dismissed list: then the list comes back with that item alone.
  const outdated = backup.data?.sheetOutdated === true;
  const data = setup.data;
  if (data === undefined || (data.listDismissed && !outdated)) return null;
  const items = setupItems(data, t, backup.data).filter((item) => !data.listDismissed || item.id === 'backupKey');
  if (items.every((item) => item.done)) return null;
  return (
    <section aria-labelledby="overview-setup" className="card stack-sm" data-testid="setup-list">
      <h2 id="overview-setup">{t('setup.title')}</h2>
      <p className="muted">{t('setup.lead')}</p>
      <ul className={styles['setupList']}>
        {items.map((item) => (
          <li key={item.id} data-done={item.done} data-testid={`setup-item-${item.id}`}>
            <span className={styles['setupName']}>{item.label}</span>
            <span className={item.done ? 'status status-r-booked' : 'muted'}>{item.state}</span>
            {item.action}
          </li>
        ))}
      </ul>
      {dismiss.error !== null && <ErrorNotice error={dismiss.error} />}
      {canWrite && (
        <div>
          <button type="button" className="btn btn-quiet btn-sm" disabled={dismiss.isPending} onClick={() => dismiss.mutate()}>
            {t('setup.dismiss')}
          </button>
        </div>
      )}
    </section>
  );
}
