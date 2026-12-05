import { useMutation } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, useState, type FormEvent } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { useI18n } from '../../i18n';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { parseMoneyText } from '../../lib/moneyInput';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { Dialog } from '../../ui/Dialog';
import { TAX_PARTS, type TaxPart } from './taxPartsModel';

const PART_LABEL = {
  vat: 'bankBook.taxOffice.part.vat',
  vat_charges: 'bankBook.taxOffice.part.vat_charges',
  income_tax: 'bankBook.taxOffice.part.income_tax',
  income_tax_charges: 'bankBook.taxOffice.part.income_tax_charges',
} as const;

const today = (): string => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

function TransferForm({ titleId, onClose }: { titleId: string; onClose: () => void }) {
  const { t } = useI18n();
  const [from, setFrom] = useState<TaxPart>('vat');
  const [to, setTo] = useState<TaxPart>('income_tax');
  const [amountText, setAmountText] = useState('');
  const [dateText, setDateText] = useState(isoToInput(today()));
  const [description, setDescription] = useState('');
  const [showMissing, setShowMissing] = useState(false);
  const [draft, setDraft] = useState<CommandOutput<'tax_account.transfer'>['entry'] | undefined>(undefined);
  const [posted, setPosted] = useState<string | undefined>(undefined);
  const amount = parseMoneyText(amountText);
  const date = parseDateText(dateText);
  const amountError = amount.ok ? (amount.minor < 1 ? t('form.required') : undefined) : amount.code === 'empty' ? t('form.required') : amount.code === 'ambiguous' ? t('invoice.line.price.ambiguous') : t('invoice.line.price.invalid');
  const ready = amount.ok && amountError === undefined && date.ok && from !== to;

  // The draft is made once; when posting fails the next try posts the same draft instead of making another.
  const save = useMutation({
    mutationFn: async () => {
      let entry = draft;
      if (entry === undefined) {
        if (!amount.ok || !date.ok) throw new Error('not ready');
        const text = description.trim();
        entry = (await callCommand('tax_account.transfer', { date: date.iso, amount: amount.minor, from, to, ...(text !== '' && { description: text }) })).entry;
        setDraft(entry);
      }
      await callCommand('journal.post', { id: entry.id });
      return entry;
    },
    onSuccess: (entry) => setPosted(entry.id),
  });

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setShowMissing(true);
    if (ready) save.mutate();
  };

  if (posted !== undefined) {
    return (
      <div className="stack" data-testid="tax-transfer-done">
        <h2 id={titleId}>{t('taxTransfer.title')}</h2>
        <Alert kind="ok" live>
          <span>{t('taxTransfer.done')}</span>
        </Alert>
        <div className="cluster">
          <Link to="/journal/$entryId" params={{ entryId: posted }} className="btn" data-testid="tax-transfer-open">
            {t('taxTransfer.open')}
          </Link>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            {t('common.close')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <form className="stack" onSubmit={submit} noValidate data-testid="tax-transfer-form">
      <h2 id={titleId}>{t('taxTransfer.title')}</h2>
      <p className="muted">{t('taxTransfer.lead')}</p>
      {save.error !== null && <ErrorNotice error={save.error} />}
      {draft !== undefined && save.error !== null && <p className="hint">{t('taxTransfer.draftKept')}</p>}
      <div className="field">
        <label htmlFor="tax-transfer-from">{t('taxTransfer.from')}</label>
        <select id="tax-transfer-from" className="select" value={from} disabled={draft !== undefined} onChange={(event) => setFrom(event.target.value as TaxPart)}>
          {TAX_PARTS.map((part) => (
            <option key={part} value={part}>
              {t(PART_LABEL[part])}
            </option>
          ))}
        </select>
        <div className="hint">{t('taxTransfer.from.hint')}</div>
      </div>
      <div className="field">
        <label htmlFor="tax-transfer-to">{t('taxTransfer.to')}</label>
        <select id="tax-transfer-to" className="select" value={to} disabled={draft !== undefined} onChange={(event) => setTo(event.target.value as TaxPart)}>
          {TAX_PARTS.map((part) => (
            <option key={part} value={part}>
              {t(PART_LABEL[part])}
            </option>
          ))}
        </select>
        <div className="hint">{t('taxTransfer.to.hint')}</div>
        {from === to && <div className="field-error">{t('taxTransfer.same')}</div>}
      </div>
      <div className="field">
        <label htmlFor="tax-transfer-amount">{t('taxTransfer.amount')}</label>
        <input
          id="tax-transfer-amount"
          className="input"
          inputMode="decimal"
          autoComplete="off"
          value={amountText}
          readOnly={draft !== undefined}
          onChange={(event) => setAmountText(event.target.value)}
          aria-invalid={showMissing && amountError !== undefined ? true : undefined}
          style={{ maxWidth: '12rem' }}
        />
        {showMissing && amountError !== undefined && <div className="field-error">{amountError}</div>}
      </div>
      <DateField label={t('taxTransfer.date')} text={dateText} onTextChange={setDateText} hint={t('taxTransfer.date.hint')} readOnly={draft !== undefined} required error={showMissing && !date.ok && date.code === 'empty' ? t('form.required') : undefined} />
      <div className="field">
        <label htmlFor="tax-transfer-description">{t('bankBook.description')}</label>
        <input id="tax-transfer-description" className="input" autoComplete="off" value={description} readOnly={draft !== undefined} onChange={(event) => setDescription(event.target.value)} />
      </div>
      <p className="hint">{t('taxTransfer.note')}</p>
      <div className="cluster">
        <button type="submit" className="btn btn-primary" disabled={save.isPending} data-testid="tax-transfer-submit">
          {t('taxTransfer.submit')}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

/** "Umbuchung am Abgabenkonto": a set-off between two parts of the tax account, with no bank movement; the entry is made and posted. */
export function TaxAccountTransferButton() {
  const { t } = useI18n();
  const titleId = useId();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn" onClick={() => setOpen(true)} data-testid="tax-transfer-open-dialog">
        {t('taxTransfer.open.button')}
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} labelledBy={titleId}>
        {open && <TransferForm titleId={titleId} onClose={() => setOpen(false)} />}
      </Dialog>
    </>
  );
}
