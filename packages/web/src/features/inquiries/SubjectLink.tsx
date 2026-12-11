import { Link } from '@tanstack/react-router';
import { useCommandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { refOfVatPeriod, periodParams } from '../vat/vatModel';
import type { InquirySubject } from './inquiryModel';

/** "Beleg Lieferant 2026-17": the kind in words and the label the server read now. */
export function useSubjectText(subject: InquirySubject): string {
  const { t } = useI18n();
  const kind = t(`inq.kind.${subject.kind}`);
  return subject.label === null ? kind : `${kind} ${subject.label}`;
}

/** The bank transaction lives on the page of its bank account: the account is read once the link is shown. */
function BankTransactionLink({ subject, text }: { subject: InquirySubject; text: string }) {
  const transaction = useCommandQuery('bank_transaction.get', { id: subject.id }, { staleTime: 5 * 60_000 });
  const account = transaction.data?.transaction.bankAccountId;
  if (account === undefined) return <>{text}</>;
  return (
    <Link to="/bank" search={{ account, tx: subject.id }}>
      {text}
    </Link>
  );
}

/** A VAT return is a stored filing: its period, read once the link is shown, gives the page. */
function VatReturnLink({ subject, text }: { subject: InquirySubject; text: string }) {
  const filing = useCommandQuery('vat_return.get', { filingId: subject.id }, { staleTime: 5 * 60_000 });
  const period = filing.data?.period;
  if (period === undefined) return <>{text}</>;
  return (
    <Link to="/vat/$kind/$year/$number" params={periodParams(refOfVatPeriod(period))}>
      {text}
    </Link>
  );
}

/** The thing an inquiry is about, as a link to the place where it is looked at. */
export function SubjectLink({ subject }: { subject: InquirySubject }) {
  const text = useSubjectText(subject);
  switch (subject.kind) {
    case 'receipt':
      return (
        <Link to="/receipts/$receiptId" params={{ receiptId: subject.id }}>
          {text}
        </Link>
      );
    case 'invoice':
      return (
        <Link to="/invoices/$invoiceId" params={{ invoiceId: subject.id }}>
          {text}
        </Link>
      );
    case 'estimate':
      return (
        <Link to="/estimates/$estimateId" params={{ estimateId: subject.id }}>
          {text}
        </Link>
      );
    case 'journal_entry':
      return (
        <Link to="/journal/$entryId" params={{ entryId: subject.id }}>
          {text}
        </Link>
      );
    case 'asset':
      return (
        <Link to="/assets/$assetId" params={{ assetId: subject.id }}>
          {text}
        </Link>
      );
    case 'bank_transaction':
      return <BankTransactionLink subject={subject} text={text} />;
    case 'vat_return':
      return <VatReturnLink subject={subject} text={text} />;
  }
}
