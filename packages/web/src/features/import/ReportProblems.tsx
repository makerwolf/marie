import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useI18n } from '../../i18n';
import { domainText, reasonText, type Report } from './importModel';
import { groupProblems, type ProblemGroup, type ProblemRow } from './reportGroups';
import styles from './Import.module.css';

const KINDS = ['resource', 'row', 'voucher', 'invoice', 'position', 'payment', 'account', 'file', 'receipt', 'entry', 'year', 'contact', 'item', 'estimate'] as const;
type Kind = (typeof KINDS)[number];
const isKind = (kind: string): kind is Kind => (KINDS as readonly string[]).includes(kind);

/**
 * What the report says about the records the import does not take as they are, grouped by what the person does about it:
 * something to do before the import, records that stay behind, records to look at afterwards, and facts.
 */
export function ReportProblems({ report }: { report: Report }) {
  const { t } = useI18n();
  const [codes, setCodes] = useState(false);
  const groups = groupProblems(report.problems, report.mode === 'dry_run');
  return (
    <section className="stack-sm" aria-labelledby="import-problems">
      <h3 id="import-problems" className="h4">
        {t('import.report.know.title')}
      </h3>
      {groups.length === 0 ? (
        <p className="muted">{t('import.report.know.none')}</p>
      ) : (
        <>
          <label className="check">
            <input type="checkbox" checked={codes} onChange={(event) => setCodes(event.target.checked)} />
            <span>{t('import.report.know.codes')}</span>
          </label>
          {groups.map((group) => (group.key === 'info' ? <InfoGroup key={group.key} group={group} codes={codes} /> : <Group key={group.key} group={group} codes={codes} />))}
        </>
      )}
    </section>
  );
}

function Group({ group, codes }: { group: ProblemGroup; codes: boolean }) {
  const { t } = useI18n();
  const id = `import-problems-${group.key}`;
  return (
    <section className="stack-sm" aria-labelledby={id} data-testid={id}>
      <h4 id={id} className="h5">
        {t(`import.report.group.${group.key as 'todo' | 'skipped' | 'flagged'}.title`)}
      </h4>
      <p className="muted">{t(`import.report.group.${group.key as 'todo' | 'skipped' | 'flagged'}.lead`)}</p>
      <Rows rows={group.rows} codes={codes} />
      {group.hasDocuments && (
        <p>
          <Link to="/settings/import" search={{ step: 'exceptions' }}>
            {t('import.report.group.skipped.documents')}
          </Link>
        </p>
      )}
    </section>
  );
}

/** Facts only: closed until a person opens them. */
function InfoGroup({ group, codes }: { group: ProblemGroup; codes: boolean }) {
  const { t } = useI18n();
  return (
    <details data-testid="import-problems-info">
      <summary>{t('import.report.group.info.title')}</summary>
      <div className="stack-sm">
        <p className="muted">{t('import.report.group.info.lead')}</p>
        <Rows rows={group.rows} codes={codes} />
      </div>
    </details>
  );
}

function Rows({ rows, codes }: { rows: readonly ProblemRow[]; codes: boolean }) {
  return (
    <ul className={styles['list']}>
      {rows.map((row) => (
        <li key={`${row.reason}/${row.kind}`}>
          <Row row={row} codes={codes} />
        </li>
      ))}
    </ul>
  );
}

function Row({ row, codes }: { row: ProblemRow; codes: boolean }) {
  const i18n = useI18n();
  const { t } = i18n;
  const kind = isKind(row.kind) ? t(`import.report.kind.${row.kind}`, { count: row.count }) : `${i18n.number(row.count)} ${row.kind}`;
  const rejected = row.reason.startsWith('rejected:');
  const known = rejected || i18n.has(`import.reason.${row.reason}`);
  // a refusal of a command is counted as `rejected:<code>`: the sentence of the code, where there is one
  const sentence = rejected ? t('import.report.rejected', { reason: domainText(i18n, row.reason.slice('rejected:'.length)) }) : reasonText(i18n, row.reason);
  return (
    <>
      {kind}: {sentence}
      {(codes || !known) && (
        <>
          {' '}
          <code className={styles['code']}>{row.reason}</code>
        </>
      )}
      {row.step !== null && (
        <>
          {' '}
          <Link to="/settings/import" search={{ step: row.step }}>
            {t('import.report.toStep', { step: t(`import.step.${row.step}`) })}
          </Link>
        </>
      )}
    </>
  );
}
