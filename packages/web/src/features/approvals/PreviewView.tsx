import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useI18n } from '../../i18n';
import { EntryLines } from '../journal/JournalDetail';
import type { Entry } from '../journal/shared';
import styles from './Approvals.module.css';
import { asChartPreview, asEntry, asFilingPreview, isRecord, type Json } from './model';

const CHART_LIST_LIMIT = 8;

function Facts({ rows }: { rows: readonly (readonly [string, string])[] }) {
  return (
    <dl className={styles['facts']}>
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A value of an unknown command, readable: scalars as text, lists as a count, objects as a nested list (two levels deep, then a count). */
function Value({ value, depth }: { value: unknown; depth: number }) {
  const { t } = useI18n();
  if (value === null || value === undefined) return <span className="muted">–</span>;
  if (typeof value === 'boolean') return <>{value ? t('approvals.generic.yes') : t('approvals.generic.no')}</>;
  if (typeof value === 'string' || typeof value === 'number') return <span className={typeof value === 'number' ? 'num' : undefined}>{String(value)}</span>;
  if (Array.isArray(value)) {
    if (value.length === 0) return <span className="muted">{t('approvals.generic.empty')}</span>;
    if (depth >= 2 || value.some((item) => typeof item === 'object' && item !== null)) return <>{t('approvals.generic.items', { count: value.length })}</>;
    return <>{value.map(String).join(', ')}</>;
  }
  if (isRecord(value)) {
    if (depth >= 2) return <>{t('approvals.generic.items', { count: Object.keys(value).length })}</>;
    return <KeyValues data={value} depth={depth + 1} />;
  }
  return <>{String(value)}</>;
}

function KeyValues({ data, depth = 0 }: { data: Json; depth?: number }) {
  const entries = Object.entries(data);
  const { t } = useI18n();
  if (entries.length === 0) return <span className="muted">{t('approvals.generic.empty')}</span>;
  return (
    <dl className={styles['facts']}>
      {entries.map(([key, value]) => (
        <div key={key}>
          <dt className="mono">{key}</dt>
          <dd>
            <Value value={value} depth={depth} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function PostPreview({ entry }: { entry: Entry }) {
  const { t, date } = useI18n();
  return (
    <div className="stack-sm">
      <p>{t('approvals.post.lead')}</p>
      <Facts rows={[[t('approvals.post.date'), date(entry.entryDate, 'long')], [t('approvals.post.description'), entry.description === '' ? t('journal.noDescription') : entry.description]]} />
      <EntryLines entry={entry} />
    </div>
  );
}

function ReversePreview({ entry, preview }: { entry: Entry; preview: Json }) {
  const { t, date } = useI18n();
  const mirrored = Array.isArray(preview['mirroredLines']) ? asEntry({ ...entry, lines: preview['mirroredLines'] }) : undefined;
  return (
    <div className="stack-sm">
      <p>{t('approvals.reverse.lead')}</p>
      <Facts
        rows={[
          [t('approvals.reverse.original'), `${entry.sequenceNo === null ? '' : `${t('journal.detail.numbered', { number: entry.sequenceNo })} · `}${date(entry.entryDate)} · ${entry.description === '' ? t('journal.noDescription') : entry.description}`],
        ]}
      />
      <p>
        <Link to="/journal/$entryId" params={{ entryId: entry.id }}>
          {t('approvals.reverse.openOriginal')}
        </Link>
      </p>
      {mirrored !== undefined && (
        <>
          <h4 className={styles['subhead']}>{t('approvals.reverse.mirror')}</h4>
          <EntryLines entry={mirrored} />
        </>
      )}
    </div>
  );
}

function ChartPreview({ preview }: { preview: NonNullable<ReturnType<typeof asChartPreview>> }) {
  const { t } = useI18n();
  const shown = preview.wouldCreate.slice(0, CHART_LIST_LIMIT);
  return (
    <div className="stack-sm">
      <p>{t('approvals.chart.lead', { count: preview.wouldCreate.length, existing: preview.existing })}</p>
      {shown.length > 0 && (
        <ul className={styles['plain']}>
          {shown.map((account) => (
            <li key={account.key}>{account.name}</li>
          ))}
          {preview.wouldCreate.length > shown.length && <li className="muted">{t('approvals.chart.more', { count: preview.wouldCreate.length - shown.length })}</li>}
        </ul>
      )}
    </div>
  );
}

function FilingPreviewView({ command, filing }: { command: string; filing: NonNullable<ReturnType<typeof asFilingPreview>> }) {
  const { t, date, money } = useI18n();
  const period = `${date(filing.period.from)} – ${date(filing.period.to)}`;
  if (command === 'vat_return.start_correction') {
    return (
      <div className="stack-sm">
        <p>{t('approvals.correction.lead')}</p>
        <Facts rows={[[t('approvals.submit.period'), period]]} />
        <p>{t('approvals.correction.unlocks', { from: date(filing.period.from), to: date(filing.period.to) })}</p>
      </div>
    );
  }
  const rows: [string, string][] = [[t('approvals.submit.period'), period]];
  if (filing.submittedOn !== undefined) rows.push([t('approvals.submit.date'), date(filing.submittedOn, 'long')]);
  if (filing.payable !== undefined) rows.push([filing.payable < 0 ? t('approvals.submit.credit') : t('approvals.submit.payable'), money(Math.abs(filing.payable), 'EUR')]);
  return (
    <div className="stack-sm">
      <p>{t('approvals.submit.lead')}</p>
      <Facts rows={rows} />
      <p>{t('approvals.submit.locks', { from: date(filing.period.from), to: date(filing.period.to) })}</p>
    </div>
  );
}

/**
 * What would happen if the person approves, in words and tables: the preview that MARIE computed from the stored input
 * (never the agent's own description of it). Commands with a known preview shape get a readable view; any other command
 * shows its preview or, without one, the stored input as a plain list, so nothing is ever approved blind.
 */
export function PreviewView({ command, input, preview }: { command: string; input: unknown; preview: unknown }) {
  const { t } = useI18n();
  const body = ((): ReactNode => {
    if (isRecord(preview)) {
      if (command === 'journal.post') {
        const entry = asEntry(preview['wouldPost']);
        if (entry !== undefined) return <PostPreview entry={entry} />;
      }
      if (command === 'journal.reverse') {
        const entry = asEntry(preview['wouldReverse']);
        if (entry !== undefined) return <ReversePreview entry={entry} preview={preview} />;
      }
      if (command === 'chart.install_country_template' || command === 'chart.install_template') {
        const chart = asChartPreview(preview);
        if (chart !== undefined) return <ChartPreview preview={chart} />;
      }
      if (command === 'vat_return.mark_submitted' || command === 'vat_return.start_correction') {
        const filing = asFilingPreview(command, preview);
        if (filing !== undefined) return <FilingPreviewView command={command} filing={filing} />;
      }
    }
    if (isRecord(input)) {
      return (
        <div className="stack-sm">
          {preview === null || preview === undefined ? <p className="muted">{t('approvals.preview.none')}</p> : null}
          <p>{t('approvals.generic.lead')}</p>
          <KeyValues data={isRecord(preview) ? preview : input} />
        </div>
      );
    }
    return <p className="muted">{t('approvals.preview.none')}</p>;
  })();
  return (
    <section className={styles['preview']} aria-label={t('approvals.preview.title')}>
      <h3 className={styles['subhead']}>{t('approvals.preview.title')}</h3>
      {body}
    </section>
  );
}
