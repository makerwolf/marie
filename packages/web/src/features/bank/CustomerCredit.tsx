import { useMutation, useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { ContactPicker } from '../contacts/ContactPicker';
import { taxCodeLabel, useTaxCodes } from '../receipts/taxCodes';
import type { Transaction } from './bankModel';

/** The invoices a transaction is matched to (not reversed), each once. */
export function matchedInvoiceIds(transaction: Pick<Transaction, 'links'>): string[] {
  const ids = transaction.links.filter((link) => link.entryStatus !== 'reversed' && link.invoice !== null).map((link) => (link.invoice as { id: string }).id);
  return [...new Set(ids)];
}

const DESCRIPTION = { 'de-AT': 'Guthaben aus Überzahlung', en: 'Credit from overpayment' } as const;

/**
 * "Guthaben des Kunden" (ADR-0047, section 4): the customer paid more than the invoice. The rest of the transaction becomes the draft
 * of an advance invoice over exactly that amount (the line is entered as a gross price, so the amount is met to the cent). MARIE issues
 * nothing: the person looks at the draft in the invoice editor, issues it and matches the rest of the transaction to it.
 */
export function CustomerCredit({ transaction }: { transaction: Transaction }) {
  const i18n = useI18n();
  const { t, money } = i18n;
  const navigate = useNavigate();
  const canDraft = useCan('invoices:write');
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const rest = transaction.openAmount;
  const matched = matchedInvoiceIds(transaction);
  const only = matched.length === 1 ? matched[0] : undefined;

  const source = useQuery({ ...commandQuery('invoice.get', { id: only ?? '' }, 30_000), enabled: open && only !== undefined });
  const document = source.data?.document;
  const first = document?.lines[0];
  const waiting = only !== undefined && document === undefined && !source.isError;

  const [contactId, setContactId] = useState<string | null>(null);
  const [accountId, setAccountId] = useState('');
  const [taxCodeKey, setTaxCodeKey] = useState('');
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (document === undefined || touched) return;
    setContactId(document.contactId);
    setAccountId(first?.accountId ?? '');
    setTaxCodeKey(first?.taxCodeKey ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.data, touched]);

  const today = new Date().toISOString().slice(0, 10);
  const accountsQuery = useQuery({ ...commandQuery('account.list', { activeOnly: true }, 5 * 60_000), enabled: open });
  const accounts = (accountsQuery.data?.accounts ?? []).filter((account) => account.kind === 'income');
  const { codes } = useTaxCodes(today, 'income');

  const create = useMutation({
    mutationFn: () => {
      const language = document?.language;
      return callCommand('invoice.draft.create', {
        contactId: contactId as string,
        kind: 'advance',
        noSupplyTimeAgreed: true,
        priceMode: 'gross',
        ...(language !== undefined && { language }),
        lines: [{ description: DESCRIPTION[language ?? 'de-AT'], unitPrice: rest, ...(accountId !== '' && { accountId }), ...(taxCodeKey !== '' && { taxCodeKey }) }],
      });
    },
    onSuccess: (created) => {
      setOpen(false);
      void navigate({ to: '/invoices/$invoiceId', params: { invoiceId: created.id }, search: { fromTx: transaction.id } });
    },
  });

  if (transaction.amount <= 0 || rest <= 0 || !canDraft) return null;
  const close = (): void => {
    create.reset();
    setOpen(false);
  };
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (contactId !== null && !create.isPending) create.mutate();
  };
  return (
    <section className="stack" aria-labelledby="customer-credit-title" data-testid="customer-credit">
      <h3 id="customer-credit-title" className="h3">
        {t('bankCredit.title')}
      </h3>
      <p className="muted">{t('bankCredit.lead')}</p>
      <div>
        <button type="button" className="btn" onClick={() => setOpen(true)} data-testid="customer-credit-open">
          {t('bankCredit.open')}
        </button>
      </div>
      <Dialog open={open} onClose={close} labelledBy={titleId}>
        {open && (
          <form className="stack" onSubmit={submit} noValidate data-testid="customer-credit-dialog">
            <h2 id={titleId}>{t('bankCredit.dialog.title')}</h2>
            <p>{t('bankCredit.dialog.does', { amount: money(rest, transaction.currency) })}</p>
            <p className="hint">{t('bankCredit.dialog.next')}</p>
            {matched.length > 1 && <p className="hint">{t('bankCredit.several')}</p>}
            {source.isError && <ErrorNotice error={source.error} />}
            {waiting ? (
              <p role="status" className="muted">
                {t('common.loading')}
              </p>
            ) : (
              <>
                <ContactPicker
                  value={contactId}
                  onChange={(next) => {
                    setTouched(true);
                    setContactId(next);
                  }}
                  current={document?.contactId != null ? { id: document.contactId, name: document.contactName } : undefined}
                  canCreate={false}
                />
                <div className="field">
                  <label htmlFor="credit-account">{t('bankCredit.account')}</label>
                  <select
                    id="credit-account"
                    className="select"
                    value={accountId}
                    onChange={(event) => {
                      setTouched(true);
                      setAccountId(event.target.value);
                    }}
                  >
                    <option value="">{t('bankCredit.default')}</option>
                    {accounts.map((account) => (
                      <option key={account.id} value={account.id}>
                        {account.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="credit-tax">{t('bankCredit.taxCode')}</label>
                  <select
                    id="credit-tax"
                    className="select"
                    value={taxCodeKey}
                    onChange={(event) => {
                      setTouched(true);
                      setTaxCodeKey(event.target.value);
                    }}
                  >
                    <option value="">{t('bankCredit.default')}</option>
                    {codes.map((code) => (
                      <option key={code.key} value={code.key}>
                        {taxCodeLabel(i18n, code)}
                      </option>
                    ))}
                  </select>
                  <div className="hint">{t('bankCredit.taxCode.hint')}</div>
                </div>
              </>
            )}
            {create.error !== null && <ErrorNotice error={create.error} />}
            <div className="cluster">
              <button type="submit" className="btn btn-primary" disabled={contactId === null || waiting || create.isPending} data-testid="customer-credit-confirm">
                {t('bankCredit.confirm')}
              </button>
              <button type="button" className="btn" onClick={close}>
                {t('common.cancel')}
              </button>
            </div>
          </form>
        )}
      </Dialog>
    </section>
  );
}
