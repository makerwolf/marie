import { Link } from '@tanstack/react-router';
import { useI18n } from '../../i18n';
import type { Doc } from '../invoices/model';

/** On an invoice made from an estimate: one line, "Aus Angebot AN-2026-0001", linking back to it. Nothing for any other document. */
export function FromEstimate({ doc }: { doc: Pick<Doc, 'id' | 'links'> }) {
  const { t } = useI18n();
  const link = doc.links.find((entry) => entry.relation === 'converted_to' && entry.toDocumentId === doc.id);
  if (link === undefined) return null;
  const number = link.fromNumber ?? '';
  const [before = '', after = ''] = t('invoice.fromEstimate', { number: '\u0000' }).split('\u0000');
  return (
    <span data-testid="from-estimate">
      {' · '}
      {before}
      <Link to="/estimates/$estimateId" params={{ estimateId: link.fromDocumentId }}>
        {number}
      </Link>
      {after}
    </span>
  );
}
