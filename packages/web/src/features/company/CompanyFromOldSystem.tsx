import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import type { CommandOutput } from '../../api/client';
import { useCan, useCommandMutation } from '../../api/hooks';
import { useI18n, type MessageKey } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { useImportDraft } from '../import/importQueries';
import { TokenForm, type Place } from '../import/TokenForm';

/** The fields of the company form the proposal can fill, in the order of the page. */
export const TAKEABLE = ['legalName', 'addressLine1', 'postalCode', 'city', 'vatId', 'taxNumber', 'companyRegisterNumber', 'email', 'phone', 'web', 'iban', 'bic', 'defaultPaymentDays', 'invoiceFooterText'] as const;
export type TakeableField = (typeof TAKEABLE)[number];
export type Taken = Partial<Record<TakeableField, string>>;

const LABEL: Record<TakeableField, MessageKey> = {
  legalName: 'company.legalName',
  addressLine1: 'contact.address1',
  postalCode: 'contact.postalCode',
  city: 'contact.city',
  vatId: 'company.vatId',
  taxNumber: 'company.taxNumber',
  companyRegisterNumber: 'company.register',
  email: 'contact.email',
  phone: 'contact.phone',
  web: 'company.web',
  iban: 'company.iban',
  bic: 'company.bic',
  defaultPaymentDays: 'company.paymentDays',
  invoiceFooterText: 'company.footer',
};
/** Fields of the old record that are listed as not taken but are no field of this table. */
const OTHER_LABEL: Record<string, MessageKey> = { country: 'contact.country', smallSettlement: 'company.fromOld.field.smallSettlement', bankAccountHolder: 'company.bankHolder', addressLine2: 'contact.address2', record: 'company.fromOld.field.record' };

type Proposal = CommandOutput<'import_draft.fetch_company_proposal'>;
type Answer = Proposal & { readonly source: 'export' | 'token'; readonly exportName: string | null };

const same = (a: string, b: string): boolean => a.trim() === b.trim();

function Proposed({ answer, values, onTake, onClose }: { answer: Answer; values: Record<TakeableField, string>; onTake: (taken: Taken) => void; onClose: () => void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const rows = TAKEABLE.filter((field) => answer.proposal[field] !== undefined).map((field) => ({ field, old: String(answer.proposal[field]), now: values[field] }));
  // Preselected only where the field of "Meine Firma" is empty; fields that are equal have no box.
  const [checked, setChecked] = useState<ReadonlySet<TakeableField>>(() => new Set(rows.filter((row) => row.now.trim() === '' && !same(row.now, row.old)).map((row) => row.field)));
  const differing = rows.filter((row) => !same(row.now, row.old));
  const chosen = differing.filter((row) => checked.has(row.field));

  // The sentences for what was not taken: one per code, with the fields it concerns.
  const byCode = new Map<string, string[]>();
  for (const entry of answer.notTaken) byCode.set(entry.code, [...(byCode.get(entry.code) ?? []), entry.field]);
  const named = (fields: readonly string[]): string => fields.map((field) => t((LABEL as Record<string, MessageKey>)[field] ?? OTHER_LABEL[field] ?? 'company.fromOld.field.record')).join(', ');
  const sentence = (code: string, fields: readonly string[]): string => {
    const key = `company.fromOld.code.${code}`;
    return i18n.has(key) ? t(key, { fields: named(fields) }) : `${code}: ${named(fields)}`;
  };
  const ordered = [...byCode.entries()].filter(([code]) => code !== 'country_reference_unresolved' && code !== 'tax_treatment_not_taken');

  return (
    <div className="stack" data-testid="company-proposal">
      {differing.length === 0 ? (
        <Alert kind="info" live={false}>
          <span>{rows.length === 0 ? t('company.fromOld.nothing') : t('company.fromOld.allEqual')}</span>
        </Alert>
      ) : (
        <p className="muted">{t('company.fromOld.tableLead')}</p>
      )}
      {rows.length > 0 && (
        <div className="table-wrap">
          <table>
            <caption className="visually-hidden">{t('company.fromOld.caption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('company.fromOld.col.field')}</th>
                <th scope="col">{t('company.fromOld.col.now')}</th>
                <th scope="col">{t('company.fromOld.col.old')}</th>
                <th scope="col">{t('company.fromOld.col.take')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const equal = same(row.now, row.old);
                return (
                  <tr key={row.field} data-field={row.field}>
                    <th scope="row">{t(LABEL[row.field])}</th>
                    <td>{row.now.trim() === '' ? <span className="muted">{t('company.fromOld.empty')}</span> : <span style={{ whiteSpace: 'pre-wrap' }}>{row.now}</span>}</td>
                    <td>
                      <span style={{ whiteSpace: 'pre-wrap' }}>{row.old}</span>
                    </td>
                    <td>
                      {equal ? (
                        <span className="muted">{t('company.fromOld.equal')}</span>
                      ) : (
                        <input
                          type="checkbox"
                          checked={checked.has(row.field)}
                          aria-label={t('company.fromOld.takeField', { field: t(LABEL[row.field]) })}
                          onChange={(event) =>
                            setChecked((current) => {
                              const next = new Set(current);
                              if (event.target.checked) next.add(row.field);
                              else next.delete(row.field);
                              return next;
                            })
                          }
                        />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="cluster">
        <button
          type="button"
          className="btn btn-primary"
          disabled={chosen.length === 0}
          onClick={() => onTake(Object.fromEntries(chosen.map((row) => [row.field, row.old])) as Taken)}
        >
          {t('company.fromOld.take')}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          {t('company.fromOld.close')}
        </button>
      </div>
      <div className="stack-sm" data-testid="company-not-taken">
        <h3 className="h4">{t('company.fromOld.notTaken.title')}</h3>
        <ul className="stack-sm">
          {byCode.has('country_reference_unresolved') && (
            <li data-code="country_reference_unresolved">
              {t('company.fromOld.code.country_reference_unresolved')} <a href="#company-identity">{t('company.fromOld.link.country')}</a>
            </li>
          )}
          {byCode.has('tax_treatment_not_taken') && (
            <li data-code="tax_treatment_not_taken">
              {t('company.fromOld.code.tax_treatment_not_taken')} <Link to="/vat">{t('company.fromOld.link.vat')}</Link>
            </li>
          )}
          {ordered.map(([code, fields]) => (
            <li key={code} data-code={code}>
              {sentence(code, fields)}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/**
 * "Aus dem alten System übernehmen": a proposal for the company form from the export chosen in the import, or fetched with a token. It
 * changes nothing by itself: taking over fills the fields of the form, and the person saves with the ordinary button. It is shown to people
 * who may read the import and write the company data; the token path also needs the right to change the import.
 */
export function CompanyFromOldSystem({ values, onTake, where }: { values: Record<TakeableField, string>; onTake: (taken: Taken) => void; where?: Place | undefined }) {
  const i18n = useI18n();
  const { t } = i18n;
  const canRead = useCan('import:read');
  const canWriteCompany = useCan('invoices:write');
  const canImportWrite = useCan('import:write');
  const draft = useImportDraft({ enabled: canRead && canWriteCompany });
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [done, setDone] = useState<number | null>(null);
  const [tokenError, setTokenError] = useState<unknown>(null);
  // gcTime 0 and a reset after every use: the mutation cache must not keep the token as a variable.
  const fromToken = useCommandMutation('import_draft.fetch_company_proposal', { gcTime: 0 });
  const fromExport = useCommandMutation('import_draft.company_proposal');

  if (!canRead || !canWriteCompany) return null;
  const unavailableText = (code: string): string => {
    const key = `company.fromOld.unavailable.${code}`;
    return i18n.has(key) ? t(key) : code;
  };
  const exportName = draft.data?.source.exportName ?? null;
  const busy = fromToken.isPending || fromExport.isPending;

  async function readExport(): Promise<void> {
    setUnavailable(null);
    setDone(null);
    try {
      const result = await fromExport.mutateAsync({});
      if (result.available) setAnswer({ proposal: result.proposal, notTaken: result.notTaken, source: 'export', exportName: result.exportName });
      else {
        setAnswer(null);
        setUnavailable(result.code ?? 'company_record_missing');
      }
    } catch {
      // the error is shown from the mutation
    }
  }

  async function fetchWithToken(token: string): Promise<void> {
    setUnavailable(null);
    setDone(null);
    setTokenError(null);
    try {
      const result = await fromToken.mutateAsync({ token });
      setAnswer({ ...result, source: 'token', exportName: null });
    } catch (error) {
      setAnswer(null);
      setTokenError(error);
    } finally {
      fromToken.reset();
    }
  }

  return (
    <section className="stack" aria-labelledby="company-from-old" data-testid="company-from-old">
      <h3 id="company-from-old" className="h4">
        {t('company.fromOld.title')}
      </h3>
      <p className="muted">{t('company.fromOld.lead')}</p>
      {exportName !== null && (
        <div className="stack-sm">
          <p>{t('company.fromOld.fromExport.text', { name: exportName })}</p>
          <div className="cluster">
            <button type="button" className="btn" disabled={busy} onClick={() => void readExport()}>
              {t('company.fromOld.fromExport')}
            </button>
          </div>
        </div>
      )}
      {canImportWrite ? (
        <div className="stack-sm">
          <p>{t('company.fromOld.fromToken.text')}</p>
          <p className="hint">{t('company.fromOld.fromToken.kept')}</p>
          <TokenForm submitLabel={t('company.fromOld.fromToken')} busy={busy} where={where} testId="company-fetch" onToken={(token) => void fetchWithToken(token)} />
        </div>
      ) : (
        <Alert kind="info" live={false}>
          <span>{t('company.fromOld.needsImportWrite')}</span>
        </Alert>
      )}
      {busy && (
        <p role="status" className="cluster">
          <span className="spinner" aria-hidden="true" />
          <span>{t('company.fromOld.reading')}</span>
        </p>
      )}
      {tokenError !== null && <ErrorNotice error={tokenError} />}
      {fromExport.error !== null && <ErrorNotice error={fromExport.error} />}
      {unavailable !== null && (
        <Alert kind="warn" live={false}>
          <span data-testid="company-unavailable">{unavailableText(unavailable)}</span>
        </Alert>
      )}
      {done !== null && (
        <p role="status" data-testid="company-taken-status">
          {t('company.fromOld.taken', { count: done })}
        </p>
      )}
      {answer !== null && (
        <Proposed
          // a new answer starts with its own preselection
          key={`${answer.source}-${JSON.stringify(answer.proposal)}`}
          answer={answer}
          values={values}
          onTake={(taken) => {
            onTake(taken);
            setDone(Object.keys(taken).length);
            setAnswer(null);
          }}
          onClose={() => setAnswer(null)}
        />
      )}
    </section>
  );
}
