import { useI18n } from '../../i18n';
import { list, num, reasonText, rec, type Report } from './importModel';
import styles from './Import.module.css';

/**
 * The report of a dry run or of a finished run: counts, codes and year labels only (the server's rule for this report).
 * The `planned` and `applied` parts are loosely typed by the API, so every read here is checked.
 */
export function ReportView({ report }: { report: Report & { applied?: Record<string, unknown> } }) {
  const { t, number } = useI18n();
  const planned = report.planned;
  const accounts = rec(planned['accounts']);
  const totals: readonly (readonly [string, number | undefined])[] = [
    ['accountsBooking', num(accounts?.['booking'])],
    ['accountsCheck', num(accounts?.['check'])],
    ['accountsTechnical', num(accounts?.['technical'])],
    ['receipts', num(planned['receipts'])],
    ['receiptsWithFile', num(planned['receiptsWithFile'])],
    ['contacts', num(planned['contacts'])],
    ['items', num(planned['items'])],
    ['partsWithStock', num(planned['partsWithStock'])],
    ['draftVouchers', num(planned['draftVouchers'])],
    ['entries', num(planned['entries'])],
    ['entryLines', num(planned['entryLines'])],
  ];
  const years = list(planned['years']);
  const openReceipts = list(planned['openYearPlans']);
  const openInvoices = list(planned['openInvoiceYearPlans']);
  const openYears = [...new Set([...openReceipts, ...openInvoices].map((entry) => num(entry['year'])).filter((year): year is number => year !== undefined))].sort((a, b) => a - b);
  const applied = report.applied === undefined ? undefined : rec(report.applied);

  return (
    <div className="stack">
      {report.blockingResources.length > 0 && (
        <section className="stack-sm" aria-labelledby="import-blocking">
          <h3 id="import-blocking" className="h4">
            {t('import.report.resources.blocking')}
          </h3>
          <ul className={styles['list']}>
            {report.blockingResources.map((name) => (
              <li key={name}>
                <code>{name}</code>
              </li>
            ))}
          </ul>
        </section>
      )}
      {report.blockingTaxYears.length > 0 && (
        <section className="stack-sm" aria-labelledby="import-tax-years">
          <h3 id="import-tax-years" className="h4">
            {t('import.report.taxYears.blocking')}
          </h3>
          <ul className={styles['list']}>
            {report.blockingTaxYears.map((year) => (
              <li key={year}>{year}</li>
            ))}
          </ul>
        </section>
      )}
      {report.missingResources.length > 0 && (
        <section className="stack-sm" aria-labelledby="import-missing">
          <h3 id="import-missing" className="h4">
            {t('import.report.resources.missing')}
          </h3>
          <ul className={styles['list']}>
            {report.missingResources.map((name) => (
              <li key={name}>
                <code>{name}</code>
              </li>
            ))}
          </ul>
        </section>
      )}

      {applied !== undefined && <AppliedView applied={applied} />}

      <section className="stack-sm" aria-labelledby="import-totals">
        <h3 id="import-totals" className="h4">
          {t('import.report.totals.title')}
        </h3>
        <dl className={styles['facts']}>
          {totals.map(([key, value]) =>
            value === undefined ? null : (
              <div key={key} style={{ display: 'contents' }}>
                <dt>{t(`import.report.totals.${key}` as 'import.report.totals.receipts')}</dt>
                <dd>{number(value)}</dd>
              </div>
            ),
          )}
        </dl>
      </section>

      {years.length > 0 && (
        <section className="stack-sm" aria-labelledby="import-years">
          <h3 id="import-years" className="h4">
            {t('import.report.years.title')}
          </h3>
          <div className="table-wrap" role="region" tabIndex={0} aria-label={t('import.report.years.caption')}>
            <table>
              <caption className="visually-hidden">{t('import.report.years.caption')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('import.report.years.year')}</th>
                  <th scope="col">{t('import.report.years.mode')}</th>
                  <th scope="col" className="num">
                    {t('import.report.years.receipts')}
                  </th>
                  <th scope="col" className="num">
                    {t('import.report.years.entries')}
                  </th>
                  <th scope="col" className="num">
                    {t('import.report.years.documentsLater')}
                  </th>
                  <th scope="col" className="num">
                    {t('import.report.years.paymentsLater')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {years.map((year) => (
                  <tr key={String(year['year'])}>
                    <th scope="row">{String(year['year'])}</th>
                    <td>{year['mode'] === 'closed' ? t('import.report.years.mode.closed') : t('import.report.years.mode.open')}</td>
                    <td className="num">{number(num(year['receipts']) ?? 0)}</td>
                    <td className="num">{number(num(year['entries']) ?? 0)}</td>
                    <td className="num">{number(num(year['documentsLater']) ?? 0)}</td>
                    <td className="num">{number(num(year['paymentsLater']) ?? 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {openYears.length > 0 && (
        <section className="stack-sm" aria-labelledby="import-open">
          <h3 id="import-open" className="h4">
            {t('import.report.open.title')}
          </h3>
          <div className="table-wrap" role="region" tabIndex={0} aria-label={t('import.report.open.caption')}>
            <table>
              <caption className="visually-hidden">{t('import.report.open.caption')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('import.report.open.year')}</th>
                  <th scope="col" className="num">
                    {t('import.report.open.receipts')}
                  </th>
                  <th scope="col" className="num">
                    {t('import.report.open.invoices')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {openYears.map((year) => {
                  const receipts = openReceipts.find((entry) => entry['year'] === year);
                  const invoices = openInvoices.find((entry) => entry['year'] === year);
                  const count = (entry: Record<string, unknown> | undefined, keys: readonly string[]): string => (entry === undefined ? '–' : number(keys.reduce((sum, key) => sum + (num(entry[key]) ?? 0), 0)));
                  return (
                    <tr key={year}>
                      <th scope="row">{year}</th>
                      <td className="num">{count(receipts, ['unpaid', 'paid'])}</td>
                      <td className="num">{count(invoices, ['unpaid', 'partlyPaid', 'paid', 'cancelled'])}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="stack-sm" aria-labelledby="import-problems">
        <h3 id="import-problems" className="h4">
          {t('import.report.problems.title')}
        </h3>
        {report.problems.length === 0 ? (
          <p className="muted">{t('import.report.problems.none')}</p>
        ) : (
          <div className="table-wrap" role="region" tabIndex={0} aria-label={t('import.report.problems.caption')}>
            <table>
              <caption className="visually-hidden">{t('import.report.problems.caption')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('import.report.problems.reason')}</th>
                  <th scope="col">{t('import.report.problems.kind')}</th>
                  <th scope="col" className="num">
                    {t('import.report.problems.count')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {report.problems.map((problem) => (
                  <tr key={`${problem.reason}/${problem.kind}`}>
                    <td>
                      <ReasonCell code={problem.reason} />
                    </td>
                    <td>{problem.kind in KINDS ? t(`import.report.kind.${problem.kind as keyof typeof KINDS}`) : problem.kind}</td>
                    <td className="num">{number(problem.count)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

const KINDS = { resource: 1, row: 1, voucher: 1, invoice: 1, position: 1, payment: 1, account: 1, file: 1, receipt: 1, entry: 1, year: 1, contact: 1, item: 1 } as const;

/** The sentence where there is one, and always the code beside it so that support and the command line report match. */
function ReasonCell({ code }: { code: string }) {
  const i18n = useI18n();
  const text = reasonText(i18n, code);
  return text === code ? (
    <code>{code}</code>
  ) : (
    <span className="stack-sm">
      <span>{text}</span>
      <span className={styles['code']}>{code}</span>
    </span>
  );
}

function AppliedView({ applied }: { applied: Record<string, unknown> }) {
  const { t, number } = useI18n();
  const created = (key: string): string | undefined => {
    const entry = rec(applied[key]);
    const made = num(entry?.['created']);
    const existing = num(entry?.['existing']);
    return made === undefined || existing === undefined ? undefined : t('import.report.applied.created', { created: number(made), existing: number(existing) });
  };
  const years = (key: string): string => {
    const value = Array.isArray(applied[key]) ? (applied[key] as unknown[]).map(String) : [];
    return value.length === 0 ? t('import.report.none') : value.join(', ');
  };
  const status = applied['status'] === 'completed' ? t('import.report.applied.status.completed') : applied['status'] === 'failed' ? t('import.report.applied.status.failed') : undefined;
  const rows: readonly (readonly [string, string | undefined])[] = [
    [t('import.report.applied.status'), status],
    [t('import.report.applied.accounts'), created('accounts')],
    [t('import.report.applied.receipts'), created('receipts')],
    [t('import.report.applied.entries'), created('entries')],
    [t('import.report.applied.contacts'), created('contacts')],
    [t('import.report.applied.items'), created('items')],
    [t('import.report.applied.drafts'), created('drafts')],
    [t('import.report.applied.yearsClosed'), years('yearsClosed')],
    [t('import.report.applied.yearsLeftOpen'), years('yearsLeftOpen')],
  ];
  return (
    <section className="stack-sm" aria-labelledby="import-applied">
      <h3 id="import-applied" className="h4">
        {t('import.report.applied.title')}
      </h3>
      <dl className={styles['facts']}>
        {rows.map(([label, value]) =>
          value === undefined ? null : (
            <div key={label} style={{ display: 'contents' }}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ),
        )}
      </dl>
    </section>
  );
}
