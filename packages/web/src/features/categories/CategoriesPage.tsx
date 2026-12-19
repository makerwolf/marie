import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, useMemo, useState } from 'react';
import { commandQuery, useCan, useCommandMutation } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { basisPointsToInput, parsePercentText } from '../../lib/moneyInput';
import { ErrorNotice } from '../../ui/Alert';
import { TextField } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { SettingsBreadcrumb } from '../../ui/SettingsBreadcrumb';
import { ListToolbar } from '../filters';
import { categoryChoices, categoryName } from '../yearEnd/yearEndModel';
import { useRefreshReport } from '../yearEnd/useRefreshReport';
import { archivedSummary, categoriesOf, filterCategories, isOwn, type CategoryAccount, type ShareDraft } from './categoriesModel';
import styles from './Categories.module.css';

const today = (): string => new Date().toISOString().slice(0, 10);

interface RowProps {
  readonly account: CategoryAccount;
  readonly accounts: readonly CategoryAccount[];
  readonly taxCodeName: string | null;
  readonly canPost: boolean;
  readonly draft: ShareDraft | undefined;
  readonly onDraft: (draft: ShareDraft | undefined) => void;
  readonly choice: string;
  readonly onChoice: (choice: string) => void;
}

function ShareSection({ account, canPost, draft, onDraft }: Pick<RowProps, 'account' | 'canPost' | 'draft' | 'onDraft'>) {
  const i18n = useI18n();
  const { t } = i18n;
  const client = useQueryClient();
  const id = useId();
  const storedBp = account.defaultPrivateShareBp ?? null;
  const storedNote = account.defaultPrivateShareNote ?? '';
  const change = useCommandMutation('account.set_private_share_default', { onSuccess: () => client.invalidateQueries({ queryKey: ['command', 'account.list'] }) });
  const percent = draft?.percent ?? (storedBp === null ? '' : basisPointsToInput(storedBp, i18n.locale));
  const note = draft?.note ?? storedNote;
  const parsed = parsePercentText(percent);
  const bp = parsed.ok ? parsed.basisPoints : undefined;
  const trimmedNote = note.trim();
  const unchanged = bp !== undefined && bp === storedBp && trimmedNote === storedNote;
  const save = (): void => {
    if (bp === undefined) return;
    change.mutate({ accountId: account.id, shareBp: bp, note: trimmedNote === '' ? null : trimmedNote }, { onSuccess: () => onDraft(undefined) });
  };
  const remove = (): void => change.mutate({ accountId: account.id, shareBp: null }, { onSuccess: () => onDraft(undefined) });

  return (
    <section className={styles['section']} aria-labelledby={`${id}-title`} data-testid="category-share">
      <h3 id={`${id}-title`} className="h4">
        {t('categories.share.title')}
      </h3>
      <p className="hint">{t('categories.share.help')}</p>
      {!account.active && storedBp !== null && (
        <p className="hint" data-testid="category-archived-default">
          {t('categories.share.archived')}
        </p>
      )}
      {!canPost ? (
        <p>{storedBp === null ? t('categories.share.none') : <>{t('categories.share.readonly', { percent: i18n.percentBp(storedBp) })}{storedNote !== '' && <> · {t('categories.share.readonly.note', { note: storedNote })}</>}</>}</p>
      ) : (
        <>
          <div className={styles['fields']}>
            <TextField
              label={t('privateShare.percent')}
              value={percent}
              onChange={(event) => onDraft({ percent: event.target.value, note })}
              error={draft !== undefined && !parsed.ok ? t(`privateShare.error.${parsed.code}` as 'privateShare.error.invalid') : undefined}
              hint={t('categories.share.percent.hint')}
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              name={`category-percent-${account.id}`}
              style={{ maxWidth: '10rem' }}
            />
            <TextField
              label={t('privateShare.note')}
              value={note}
              onChange={(event) => onDraft({ percent, note: event.target.value })}
              hint={t('privateShare.note.hint')}
              autoComplete="off"
              maxLength={200}
              name={`category-note-${account.id}`}
            />
          </div>
          <div className="cluster">
            <button type="button" className="btn btn-sm btn-primary" disabled={bp === undefined || unchanged || change.isPending} aria-label={t('categories.share.saveFor', { name: account.name })} onClick={save}>
              {t('categories.share.save')}
            </button>
            {storedBp !== null && (
              <button type="button" className="btn btn-sm btn-quiet" disabled={change.isPending} aria-label={t('categories.share.removeFor', { name: account.name })} onClick={remove}>
                {t('privateShare.default.remove')}
              </button>
            )}
          </div>
          {change.isSuccess && (
            <p className="hint" role="status">
              {t(change.variables.shareBp === null ? 'privateShare.default.removed' : 'privateShare.default.saved', { category: account.name })}
            </p>
          )}
          {change.isError && <ErrorNotice error={change.error} />}
        </>
      )}
    </section>
  );
}

function ReportSection({ account, accounts, canPost, choice, onChoice }: Pick<RowProps, 'account' | 'accounts' | 'canPost' | 'choice' | 'onChoice'>) {
  const { t } = useI18n();
  const id = useId();
  const refresh = useRefreshReport();
  const assign = useCommandMutation('account.set_report_category', { onSuccess: refresh });
  const choices = useMemo(() => categoryChoices(accounts, 'expense', null), [accounts]);
  const current = account.reportsAs ?? null;
  return (
    <section className={styles['section']} aria-labelledby={`${id}-title`} data-testid="category-report">
      <h3 id={`${id}-title`} className="h4">
        {t('categories.report.title')}
      </h3>
      <p>{current === null ? t('categories.report.none') : t('categories.report.current', { category: categoryName(accounts, current) })}</p>
      {canPost && (
        <>
          <div className={styles['assign']}>
            <div className="field">
              <label htmlFor={`${id}-select`}>{t('yearEnd.unassigned.countsAs')}</label>
              <select id={`${id}-select`} className="select" value={choice} onChange={(event) => onChoice(event.target.value)}>
                <option value="">{t('yearEnd.unassigned.choose')}</option>
                {choices.map((category) => (
                  <option key={category.key} value={category.key}>
                    {category.name}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={choice === '' || choice === current || assign.isPending}
              aria-label={t('yearEnd.unassigned.assignFor', { name: account.name })}
              onClick={() => assign.mutate({ accountId: account.id, reportsAs: choice }, { onSuccess: () => onChoice('') })}
            >
              {t('yearEnd.unassigned.assign')}
            </button>
            {current !== null && (
              <button type="button" className="btn btn-sm btn-quiet" disabled={assign.isPending} aria-label={t('categories.report.undoFor', { name: account.name })} onClick={() => assign.mutate({ accountId: account.id, reportsAs: null })}>
                {t('categories.report.undo')}
              </button>
            )}
          </div>
          {assign.isSuccess && (
            <p className="hint" role="status">
              {t(assign.variables.reportsAs === null ? 'categories.report.undone' : 'categories.report.assigned', { category: account.name })}
            </p>
          )}
          {assign.isError && <ErrorNotice error={assign.error} />}
        </>
      )}
      <p>
        <Link to="/year-end">{t('categories.report.open')}</Link>
      </p>
    </section>
  );
}

function Row({ account, accounts, taxCodeName, canPost, draft, onDraft, choice, onChoice }: RowProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const [open, setOpen] = useState(false);
  const base = useId();
  const own = isOwn(account);
  const bp = account.defaultPrivateShareBp ?? null;
  const summary = [
    bp === null ? t('categories.summary.noDefault') : t('categories.summary.default', { percent: i18n.percentBp(bp) }),
    ...(own ? [account.reportsAs == null ? t('categories.summary.notAssigned') : t('categories.summary.countsAs', { category: categoryName(accounts, account.reportsAs) })] : []),
  ].join(' · ');
  return (
    <li className={styles['row']} data-testid="category-row">
      <button type="button" className={styles['toggle']} aria-expanded={open} aria-controls={`${base}-detail`} onClick={() => setOpen(!open)}>
        <span className={styles['chevron']} aria-hidden="true">›</span>
        <span>
          {account.name}
          <span className={styles['key']}> {account.key}</span>
          <span className={styles['marks']}>
            {own && <span className={styles['mark']}>{t('categories.mark.own')}</span>}
            {account.imported && <span className={styles['mark']}>{t('categories.mark.imported')}</span>}
            {!account.active && <span className={styles['mark']}>{t('categories.mark.archived')}</span>}
          </span>
        </span>
      </button>
      <span className={styles['summary']} data-testid="category-summary">
        {summary}
      </span>
      {open && (
        <div id={`${base}-detail`} className={styles['detail']}>
          {(taxCodeName !== null || account.deductibleBp < 10_000) && (
            <dl className={styles['facts']}>
              {taxCodeName !== null && (
                <>
                  <dt>{t('categories.usualTaxCode')}</dt>
                  <dd>{taxCodeName}</dd>
                </>
              )}
              {account.deductibleBp < 10_000 && (
                <>
                  <dt>{t('categories.deductible')}</dt>
                  <dd>{i18n.percentBp(account.deductibleBp)}</dd>
                </>
              )}
            </dl>
          )}
          <ShareSection account={account} canPost={canPost} draft={draft} onDraft={onDraft} />
          {own && <ReportSection account={account} accounts={accounts} canPost={canPost} choice={choice} onChoice={onChoice} />}
        </div>
      )}
    </li>
  );
}

/** Settings: the expense categories, the default private share of each and where an own category counts in the annual report (ADR-0052). */
export function CategoriesPage() {
  const i18n = useI18n();
  const { t, locale } = i18n;
  const canPost = useCan('ledger:post');
  const accountsQuery = useQuery({ ...commandQuery('account.list', { activeOnly: false }, 0) });
  const codesQuery = useQuery({ ...commandQuery('tax_code.list', { on: today() }, 10 * 60_000) });
  const [query, setQuery] = useState('');
  const [onlyWithDefault, setOnlyWithDefault] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [drafts, setDrafts] = useState<Readonly<Record<string, ShareDraft>>>({});
  const [choices, setChoices] = useState<Readonly<Record<string, string>>>({});
  const searchId = useId();

  const all = accountsQuery.data?.accounts;
  const categories = useMemo(() => (all === undefined ? [] : categoriesOf(all)), [all]);
  const shown = useMemo(() => filterCategories(categories, { query, onlyWithDefault, showArchived }), [categories, query, onlyWithDefault, showArchived]);
  const archived = useMemo(() => archivedSummary(categories), [categories]);
  const taxNames = useMemo(() => new Map((codesQuery.data?.codes ?? []).map((code) => [code.key, (locale === 'en' ? code.labels['en'] : code.labels['de-AT']) ?? code.labels['en'] ?? code.key])), [codesQuery.data, locale]);

  return (
    <>
      <SettingsBreadcrumb current={t('categories.title')} />
      <PageHeader title={t('categories.title')} lead={t('categories.lead')} />
      <div className="stack">
        <p className="muted" data-testid="categories-future-note">
          {t('categories.share.help')}
        </p>
        {accountsQuery.isError && <ErrorNotice error={accountsQuery.error} />}
        {accountsQuery.isPending && (
          <p role="status" className="muted">
            {t('common.loading')}
          </p>
        )}
        {all !== undefined && (
          <section className="card stack" aria-labelledby="categories-list-title">
            <h2 id="categories-list-title" className="h3">
              {t('categories.list')}
            </h2>
            <ListToolbar
              search={{ id: searchId, label: t('categories.search'), placeholder: t('categories.search'), value: query, onChange: setQuery }}
              views={
                <>
                  <label className={styles['check']}>
                    <input type="checkbox" checked={onlyWithDefault} onChange={(event) => setOnlyWithDefault(event.target.checked)} />
                    <span>{t('categories.onlyWithDefault')}</span>
                  </label>
                  {archived.archived > 0 && (
                    <label className={styles['check']}>
                      <input type="checkbox" role="switch" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />
                      <span>{t('categories.showArchived')}</span>
                    </label>
                  )}
                </>
              }
            />
            {archived.archived > 0 && (
              <p className="hint" data-testid="categories-archived-count">
                {t('categories.archivedCount', { count: archived.archived, withDefault: archived.archivedWithDefault })}
              </p>
            )}
            {shown.length === 0 ? (
              <p className="muted" data-testid="categories-empty">
                {categories.length === 0 ? t('categories.empty') : t('categories.noMatch')}
              </p>
            ) : (
              <ul className={styles['list']} aria-label={t('categories.list')}>
                {shown.map((account) => (
                  <Row
                    key={account.id}
                    account={account}
                    accounts={all}
                    taxCodeName={account.defaultTaxCode === null ? null : (taxNames.get(account.defaultTaxCode) ?? account.defaultTaxCode)}
                    canPost={canPost}
                    draft={drafts[account.id]}
                    onDraft={(draft) =>
                      setDrafts((current) => {
                        const { [account.id]: _dropped, ...rest } = current;
                        return draft === undefined ? rest : { ...rest, [account.id]: draft };
                      })
                    }
                    choice={choices[account.id] ?? ''}
                    onChoice={(choice) => setChoices((current) => ({ ...current, [account.id]: choice }))}
                  />
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </>
  );
}

