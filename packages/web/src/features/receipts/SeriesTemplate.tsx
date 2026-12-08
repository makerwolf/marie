import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery, useCan, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { todayIso } from '../../i18n/format';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { Dialog } from '../../ui/Dialog';
import {
  buildVersion,
  nextPeriodAfter,
  newVersionNeedsDocumentHint,
  templateFromReceipt,
  templateFromVersion,
  emptyTemplate,
  type Problems,
  type SeriesKind,
  type TemplateForm,
  type Version,
} from './seriesForm';
import type { SeriesDetail } from './seriesModel';
import { SeriesDocument } from './SeriesParts';
import styles from './Series.module.css';
import { TemplateFields, useTemplateData } from './TemplateFields';

/** The versions of a template, newest first. */
export const versionsNewestFirst = (versions: readonly Version[]): Version[] => [...versions].sort((a, b) => b.validFrom.localeCompare(a.validFrom));

/** The template versions as a list: valid from, lines and total, the document of the version, and "remove" for a version no receipt was made from. */
export function VersionList({ series, onRemoved }: { series: SeriesDetail; onRemoved: () => void }) {
  const { t, date, money } = useI18n();
  const canWrite = useCan('receipts:write');
  const canFiles = useCan('files:read');
  const client = useQueryClient();
  const [shown, setShown] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Version | null>(null);
  const titleId = useId();
  const remove = useMutation({
    mutationFn: (version: Version) => callCommand('receipt_series.remove_template_version', { seriesId: series.id, versionId: version.id }),
    onSuccess: async () => {
      setRemoving(null);
      await client.invalidateQueries({ queryKey: ['command', 'receipt_series.get'] });
      await client.invalidateQueries({ queryKey: ['command', 'receipt_series.list'] });
      onRemoved();
    },
  });
  const versions = versionsNewestFirst(series.versions);
  return (
    <>
      <ol className={styles['versions']} data-testid="series-versions">
        {versions.map((version) => {
          const net = version.lines.reduce((sum, line) => sum + line.net, 0);
          const tax = version.lines.reduce((sum, line) => sum + line.tax, 0);
          return (
            <li key={version.id} className={`card stack-sm ${styles['version']}`} data-testid="series-version">
              <div className="cluster-between">
                <h3>{t('series.version.from', { date: date(version.validFrom) })}</h3>
                <p className="num">
                  <strong>{money(net + tax, version.currency)}</strong> <span className="muted">{t('series.version.gross')}</span>
                </p>
              </div>
              <ul className="stack-sm">
                {version.lines.map((line) => (
                  <li key={line.position}>
                    {line.description} <span className="muted">· {money(line.net, version.currency)} + {money(line.tax, version.currency)}</span>
                  </li>
                ))}
              </ul>
              <p className="muted">
                {version.receiptCount === 0 ? t('series.version.unused') : t('series.version.used', { count: version.receiptCount })}
              </p>
              <div className="cluster">
                {version.hasFile && canFiles && (
                  <button type="button" className="btn btn-sm" aria-expanded={shown === version.id} onClick={() => setShown(shown === version.id ? null : version.id)} data-testid="version-document">
                    {shown === version.id ? t('series.version.document.hide') : t('series.version.document')}
                  </button>
                )}
                {version.hasFile && !canFiles && <span className="muted">{t('review.noFileAccess')}</span>}
                {!version.hasFile && series.kind === 'standing' && <span className="muted">{t('series.version.noDocument')}</span>}
                {canWrite && version.receiptCount === 0 && (
                  <button type="button" className="btn btn-sm btn-danger" onClick={() => setRemoving(version)} aria-label={t('series.version.remove.label', { date: date(version.validFrom) })} data-testid="version-remove">
                    {t('series.version.remove')}
                  </button>
                )}
              </div>
              {shown === version.id && version.file !== null && (
                <div className={styles['viewer']}>
                  <SeriesDocument seriesId={series.id} versionId={version.id} mimeType={version.file.mimeType} fileName={version.file.originalName} />
                </div>
              )}
            </li>
          );
        })}
      </ol>
      <Dialog open={removing !== null} onClose={() => setRemoving(null)} labelledBy={titleId}>
        <div className="stack">
          <h2 id={titleId}>{t('series.version.remove.title')}</h2>
          <p>{removing === null ? '' : t('series.version.remove.body', { date: date(removing.validFrom) })}</p>
          {remove.error !== null && <ErrorNotice error={remove.error} />}
          <div className="cluster">
            <button type="button" className="btn btn-danger" disabled={remove.isPending} onClick={() => removing !== null && remove.mutate(removing)} data-testid="version-remove-confirm">
              {t('series.version.remove')}
            </button>
            <button type="button" className="btn" onClick={() => setRemoving(null)}>
              {t('common.cancel')}
            </button>
          </div>
        </div>
      </Dialog>
    </>
  );
}

/**
 * A template that is made now: either the next version of a series that has one ("Neue Version ab …"), or the first template of a series
 * without one (an imported series: kind and first period are given with it).
 */
export function TemplatePanel({ series, mode, onClose }: { series: SeriesDetail; mode: 'version' | 'initial'; onClose: () => void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const client = useQueryClient();
  const session = useSession();
  const today = todayIso();
  const baseCurrency = session.organization.baseCurrency;
  const newest = versionsNewestFirst(series.versions)[0];
  // The first template of an imported series starts from its newest receipt.
  const newestReceiptId = mode === 'initial' ? [...series.receipts].sort((a, b) => (b.issueDate ?? '').localeCompare(a.issueDate ?? ''))[0]?.id : undefined;
  const receipt = useQuery({ ...commandQuery('receipt.get', { id: newestReceiptId ?? '' }, 0), enabled: newestReceiptId !== undefined });
  const format = { amount: (minor: number) => i18n.amount(minor, newest?.currency ?? baseCurrency), percentBp: (bp: number) => i18n.percentBp(bp) };
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  if (newestReceiptId !== undefined && receipt.data === undefined && !receipt.isError) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  const initialTemplate: TemplateForm =
    newest !== undefined ? templateFromVersion(newest, format) : receipt.data !== undefined ? templateFromReceipt(receipt.data, baseCurrency, format) : emptyTemplate(baseCurrency);
  const suggestedFirst = receipt.data?.issueDate != null ? nextPeriodAfter(receipt.data.issueDate, series.intervalMonths) : today;
  return (
    <PanelBody
      key={mode}
      series={series}
      mode={mode}
      initialTemplate={initialTemplate}
      initialValidFrom={mode === 'initial' ? isoToInput(suggestedFirst) : isoToInput(today)}
      headingRef={heading}
      onClose={onClose}
      done={async () => {
        await client.invalidateQueries({ queryKey: ['command', 'receipt_series.get'] });
        await client.invalidateQueries({ queryKey: ['command', 'receipt_series.list'] });
        await client.invalidateQueries({ queryKey: ['command', 'receipt.list'] });
      }}
    />
  );
}

function PanelBody({
  series,
  mode,
  initialTemplate,
  initialValidFrom,
  headingRef,
  onClose,
  done,
}: {
  series: SeriesDetail;
  mode: 'version' | 'initial';
  initialTemplate: TemplateForm;
  initialValidFrom: string;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  onClose: () => void;
  done: () => Promise<void>;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const today = todayIso();
  const [template, setTemplate] = useState<TemplateForm>(initialTemplate);
  const [validFrom, setValidFrom] = useState(initialValidFrom);
  const [kind, setKind] = useState<SeriesKind | null>(series.kind);
  const [confirmed, setConfirmed] = useState(false);
  const [problems, setProblems] = useState<Problems>({});
  const summary = useRef<HTMLDivElement>(null);
  const parsed = parseDateText(validFrom);
  const data = useTemplateData(template, parsed.ok ? parsed.iso : today);
  const kindName = useId();
  const newest = versionsNewestFirst(series.versions)[0];
  const standing = kind === 'standing';
  const hasNewFile = template.file !== null;
  const liveTotals = (data.derived?.lines ?? []).flatMap((line) => (line.net === null || line.tax === null ? [] : [{ net: line.net, tax: line.tax }]));
  const documentHint = mode === 'version' && data.derived !== undefined && newVersionNeedsDocumentHint(kind, newest, liveTotals, hasNewFile);

  const save = useMutation({
    mutationFn: async () => {
      // A new version of a document-for-all series asks for the confirmation only when it brings a new document.
      const confirmKind: SeriesKind | null = mode === 'version' && !hasNewFile ? null : kind;
      const accountName = (id: string): string | undefined => data.accounts.find((account) => account.id === id)?.name;
      const built = buildVersion(series.id, confirmKind, validFrom, template, data.derived, {
        accountName,
        needsFile: mode === 'initial' && standing && series.file === null,
        pending: data.pending,
        confirmed,
      });
      const found: Problems = 'problems' in built ? { ...built.problems } : {};
      if (mode === 'initial' && kind === null) found['kind'] = 'series.form.kind.required';
      if (Object.keys(found).length > 0 || 'problems' in built) {
        setProblems(found);
        summary.current?.focus();
        throw new ProblemsError();
      }
      setProblems({});
      if (mode === 'initial') {
        // The template starts at the first period: kind and first period are given with it.
        await callCommand('receipt_series.update', { id: series.id, kind: kind as SeriesKind, firstPeriod: built.input.validFrom });
      }
      return callCommand('receipt_series.set_template', built.input);
    },
    onSuccess: async () => {
      await done();
      onClose();
    },
  });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    save.mutate();
  };
  const message = (key: string | undefined): string | undefined => (key === undefined ? undefined : i18n.has(key) ? i18n.t(key as 'form.required') : key);
  const serverError = save.error !== null && !(save.error instanceof ProblemsError) ? save.error : null;

  return (
    <form className={`card ${styles['form']}`} onSubmit={submit} noValidate data-testid="template-panel" aria-labelledby="template-panel-title">
      <h2 id="template-panel-title" className="h3" tabIndex={-1} ref={headingRef}>
        {mode === 'initial' ? t('series.template.create.title') : t('series.version.new.title')}
      </h2>
      <p className="muted">{mode === 'initial' ? t('series.template.create.lead') : t('series.version.new.lead')}</p>
      <div ref={summary} tabIndex={-1} className={styles['summary']}>
        {Object.keys(problems).length > 0 && (
          <Alert kind="error">
            <span>{t('series.form.problems')}</span>
          </Alert>
        )}
        {serverError !== null && <ErrorNotice error={serverError} />}
      </div>
      {mode === 'initial' && (
        <fieldset className={styles['group']}>
          <legend className="h3">{t('series.form.kind')}</legend>
          <div className={styles['choices']}>
            {(['per_period', 'standing'] as const).map((value) => (
              <label key={value} className="choice">
                <input type="radio" name={kindName} value={value} checked={kind === value} onChange={() => setKind(value)} data-testid={`kind-${value}`} />
                <span className="stack-sm">
                  <strong>{t(`series.form.kind.${value}`)}</strong>
                  <span className="hint">{t(`series.form.kind.${value}.hint`)}</span>
                </span>
              </label>
            ))}
          </div>
          {problems['kind'] !== undefined && <div className="field-error">{message(problems['kind'])}</div>}
        </fieldset>
      )}
      <div className={styles['grid']}>
        <DateField
          label={mode === 'initial' ? t('series.form.firstPeriod') : t('series.version.validFrom')}
          hint={mode === 'initial' ? t('series.form.firstPeriod.hint') : t('series.version.validFrom.hint')}
          text={validFrom}
          onTextChange={setValidFrom}
          error={message(problems['validFrom'])}
          name="validFrom"
        />
      </div>
      {documentHint && (
        <Alert kind="warn" live={false}>
          <span data-testid="version-document-hint">{t('series.version.documentHint')}</span>
        </Alert>
      )}
      <TemplateFields
        form={template}
        onForm={setTemplate}
        data={data}
        kind={kind}
        errors={problems}
        fileOptional={mode === 'version'}
        confirmWhenNeeded={mode === 'initial' || hasNewFile}
        confirmed={confirmed}
        onConfirmed={setConfirmed}
      />
      <div className="cluster">
        <button type="submit" className="btn btn-primary" disabled={save.isPending} data-testid="template-save">
          {save.isPending ? t('common.loading') : mode === 'initial' ? t('series.template.create.submit') : t('series.version.new.submit')}
        </button>
        <button type="button" className="btn" onClick={onClose} data-testid="template-cancel">
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

class ProblemsError extends Error {}

/** The call to make a template for a series that has none (an imported one). */
export function NoTemplateCall({ onOpen }: { onOpen: () => void }) {
  const { t } = useI18n();
  return (
    <Alert kind="warn" live={false} title={t('series.noTemplate.title')}>
      <span>{t('series.noTemplate.body')}</span>
      <p>
        <button type="button" className="btn btn-primary" onClick={onOpen} data-testid="template-create">
          {t('series.noTemplate.action')}
        </button>
      </p>
    </Alert>
  );
}
