import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { callCommand, type CommandOutput } from '../../api/client';
import { useCan, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { describeError } from '../../i18n/errors';

export type OwedTaxOpen = CommandOutput<'receipt.owed_tax_open'>;
type Item = OwedTaxOpen['receipts'][number];

/**
 * The unpaid purchases whose tax belongs into this period (ADR-0070 section 4), with one button that books the tax of the ready
 * ones, one after the other. A submitted period only lists them: it has to be corrected first.
 */
export function OwedTaxBox({ open, submitted, onDone }: { open: OwedTaxOpen; submitted: boolean; onDone: (message: string) => void }) {
  const i18n = useI18n();
  const { t, money, date } = i18n;
  const { baseCurrency } = useSession().organization;
  const canPost = useCan('ledger:post');
  const client = useQueryClient();
  const ready = open.receipts.filter((item) => item.status === 'ready');
  const name = (item: Item): string => [item.supplierName, item.documentNumber].filter((part) => part !== null && part !== '').join(' · ') || t('receipts.unnamed');
  const mutation = useMutation({
    mutationFn: async (items: readonly Item[]) => {
      const failed: Array<{ item: Item; message: string }> = [];
      for (const item of items) {
        try {
          await callCommand('receipt.book_owed_tax', { id: item.receiptId, description: t('vat.owed.entry', { name: name(item) }).slice(0, 500) });
        } catch (error) {
          failed.push({ item, message: describeError(error, i18n).message });
        }
      }
      return { failed, booked: items.length - failed.length };
    },
    onSuccess: async ({ booked }) => {
      await client.invalidateQueries({ predicate: (query) => /^(vat_return|receipt|journal)/u.test(String(query.queryKey[1] ?? '')) });
      if (booked > 0) onDone(t('vat.owed.done', { count: booked }));
    },
  });
  return (
    <section className="card stack-sm" aria-labelledby="owed-tax-title" data-testid="vat-owed-tax">
      <h2 id="owed-tax-title" className="h3">
        {t('vat.owed.title')}
      </h2>
      <p>{t('vat.owed.lead')}</p>
      {!submitted && <p className="muted">{t('vat.owed.paid')}</p>}
      {submitted && <p data-testid="vat-owed-submitted">{t('vat.owed.submitted')}</p>}
      <ul className="stack-sm">
        {open.receipts.map((item) => {
          const failure = mutation.data?.failed.find((entry) => entry.item.receiptId === item.receiptId);
          return (
            <li key={item.receiptId}>
              <Link to="/receipts/$receiptId" params={{ receiptId: item.receiptId }}>
                {name(item)}
              </Link>
              <br />
              <span>
                {item.base === null || item.tax === null ? t('vat.owed.noRate') : t('vat.owed.amounts', { base: money(item.base, baseCurrency), tax: money(item.tax, baseCurrency) })}
                {' · '}
                {t('vat.owed.point', { date: date(item.taxPointDate) })}
              </span>
              {item.assumed && <small className="muted"> · {t('vat.owed.assumed')}</small>}
              {item.status === 'needs_review' && <small className="muted"> · {t('vat.owed.inReview')}</small>}
              {failure !== undefined && (
                <p className="neg" role="alert">
                  {failure.message}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {open.cut && <p className="muted">{t('vat.owed.cut', { count: open.receipts.length })}</p>}
      {!submitted && canPost && ready.length > 0 && (
        <div className="cluster">
          <button type="button" className="btn btn-primary btn-sm" disabled={mutation.isPending} onClick={() => mutation.mutate(ready)} data-testid="vat-owed-book">
            {t('vat.owed.book')}
          </button>
        </div>
      )}
    </section>
  );
}
