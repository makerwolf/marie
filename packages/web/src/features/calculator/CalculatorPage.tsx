import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { commandQuery, useCan, useCommandMutation, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { Field, TextField } from '../../ui/Field';
import { MoreButton } from '../../ui/MoreButton';
import { PageHeader } from '../../ui/PageHeader';
import { ListToolbar } from '../filters';
import { useItemChoices } from '../items/model';
import { useDebounced } from '../receipts/useDebounced';
import styles from './Calculator.module.css';
import { NotAskedNotice, WhereItGoes } from './notices';
import { calculatorSettingQuery, isAsking } from './model';

type Row = CommandOutput<'calculation.list'>['calculations'][number];

/** The calculator (ADR-0079 section 10): tell a project, and find the ones told before. */
export function CalculatorPage() {
  const { t } = useI18n();
  const canWrite = useCan('estimates:write');
  return (
    <>
      <PageHeader title={t('calc.title')} lead={t('calc.lead')} />
      <div className="stack-lg">
        {canWrite && <NewProject />}
        <Calculations />
      </div>
    </>
  );
}

function NewProject() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const client = useQueryClient();
  const setting = useQuery(calculatorSettingQuery());
  const items = useItemChoices();
  const canReadItems = useCan('items:read');
  const [text, setText] = useState('');
  const [title, setTitle] = useState('');
  const create = useCommandMutation('calculation.create', {
    onSuccess: async ({ calculation }) => {
      client.setQueryData(commandQuery('calculation.get', { id: calculation.id }).queryKey, { calculation });
      void client.invalidateQueries({ queryKey: ['command', 'calculation.list'] });
      await navigate({ to: '/calculator/$calculationId', params: { calculationId: calculation.id } });
    },
  });
  const asks = setting.data !== undefined && setting.data.notAsked === null;
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (text.trim() === '' || create.isPending) return;
    create.mutate({ text, ask: asks, ...(title.trim() !== '' && { title: title.trim() }) });
  };
  return (
    <section className="card" aria-labelledby="calc-new">
      <form className="stack" onSubmit={submit}>
        <h2 id="calc-new" className="h3">
          {t('calc.new.title')}
        </h2>
        <Field label={t('calc.new.text')} hint={t('calc.new.text.hint')}>
          {(aria) => <textarea className={`input ${styles['told']}`} {...aria} rows={6} maxLength={8000} required placeholder={t('calc.new.text.placeholder')} value={text} onChange={(event) => setText(event.target.value)} data-testid="calc-text" />}
        </Field>
        <TextField label={t('calc.new.title.label')} hint={t('calc.new.title.hint')} maxLength={200} value={title} autoComplete="off" onChange={(event) => setTitle(event.target.value)} />
        {setting.isError && <ErrorNotice error={setting.error} />}
        {setting.data !== undefined && (setting.data.notAsked === null ? <WhereItGoes setting={setting.data} /> : <NotAskedNotice reason={setting.data.notAsked} />)}
        {canReadItems && !items.loading && items.items.length === 0 && (
          <p className="hint" data-testid="calc-no-items">
            {t('calc.new.noItems')} <Link to="/items">{t('calc.new.items')}</Link>
          </p>
        )}
        {create.isError && <ErrorNotice error={create.error} />}
        <div>
          <button type="submit" className="btn btn-primary" disabled={create.isPending || setting.isPending || text.trim() === ''} data-testid="calc-create">
            {create.isPending ? t('calc.new.creating') : asks ? t('calc.new.run') : t('calc.new.byHand')}
          </button>
        </div>
      </form>
    </section>
  );
}

function State({ row }: { row: Row }) {
  const { t } = useI18n();
  const [kind, text] =
    row.runState !== null && isAsking({ state: row.runState })
      ? (['draft', t('calc.state.asking')] as const)
      : row.estimateId !== null
        ? (['posted', t('calc.state.estimate')] as const)
        : row.lines === 0
          ? (['reversal', t(row.runState === 'failed' ? 'calc.state.failed' : 'calc.state.empty')] as const)
          : row.open > 0
            ? (['reversal', t('calc.state.open', { count: row.open })] as const)
            : (['posted', t('calc.state.complete')] as const);
  return <span className={`status status-${kind}`}>{text}</span>;
}

function Calculations() {
  const { t, money, dateTime } = useI18n();
  const currency = useSession().organization.baseCurrency;
  const [search, setSearch] = useState('');
  const searched = useDebounced(search.trim(), 250);
  const list = useInfiniteQuery({
    queryKey: ['command', 'calculation.list', 'pages', searched],
    placeholderData: keepPreviousData,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => callCommand('calculation.list', { limit: 50, ...(searched !== '' && { search: searched }), ...(pageParam !== undefined && { afterId: pageParam }) }, { signal }),
    getNextPageParam: (last) => last.nextAfterId ?? undefined,
    staleTime: 5_000,
    refetchInterval: (query) => (query.state.data?.pages.some((page) => page.calculations.some((row) => row.runState !== null && isAsking({ state: row.runState }))) === true ? 3000 : false),
  });
  const rows = list.data?.pages.flatMap((page) => page.calculations) ?? [];
  return (
    <section className="stack" aria-labelledby="calc-list">
      <h2 id="calc-list" className="h3">
        {t('calc.list.title')}
      </h2>
      {(rows.length > 0 || searched !== '') && <ListToolbar search={{ id: 'calc-search', label: t('calc.list.search'), placeholder: t('calc.list.search.placeholder'), value: search, onChange: setSearch }} />}
      {list.isError && <ErrorNotice error={list.error} />}
      {list.data === undefined && !list.isError ? (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      ) : rows.length === 0 ? (
        <p className="muted" data-testid="calc-empty">
          {searched === '' ? `${t('calc.list.empty')}. ${t('calc.list.empty.text')}` : t('calc.list.none')}
        </p>
      ) : (
        <div className="table-wrap" role="region" tabIndex={0} aria-label={t('calc.list.title')}>
          <table data-testid="calc-table">
            <caption className="visually-hidden">{t('calc.list.title')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('calc.list.col.project')}</th>
                <th scope="col">{t('calc.list.col.state')}</th>
                <th scope="col" className="num">
                  {t('calc.list.col.lines')}
                </th>
                <th scope="col" className="num">
                  {t('calc.list.col.sum')}
                </th>
                <th scope="col">{t('calc.list.col.date')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <th scope="row" className={styles['project']}>
                    <Link to="/calculator/$calculationId" params={{ calculationId: row.id }}>
                      {row.title ?? row.excerpt}
                    </Link>
                    {row.title !== null && <span className={styles['excerpt']}>{row.excerpt}</span>}
                  </th>
                  <td>
                    <State row={row} />
                  </td>
                  <td className="num">{row.lines}</td>
                  <td className="num">{row.lines === 0 ? '–' : money(row.sum, currency)}</td>
                  <td>{dateTime(row.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.hasNextPage && !list.isPlaceholderData && (
        <div>
          <MoreButton query={list} label={t('calc.list.more')} />
        </div>
      )}
    </section>
  );
}
