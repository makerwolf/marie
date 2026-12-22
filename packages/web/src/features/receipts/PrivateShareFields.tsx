import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, type ReactNode } from 'react';
import { useCan, useCommandMutation } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { parsePercentText } from '../../lib/moneyInput';
import { ErrorNotice } from '../../ui/Alert';
import { TextField } from '../../ui/Field';
import { InfoTip } from '../../ui/FieldHead';
import styles from './Asset.module.css';
import { infoParts } from './FieldMark';
import { splitShare, type CategoryDefault } from './privateShareModel';
import type { Derived, LineForm } from './reviewForm';

type DerivedLine = Derived['lines'][number];

export interface PrivateShareFieldsProps {
  readonly index: number;
  readonly line: LineForm;
  readonly result: DerivedLine | undefined;
  readonly currency: string;
  /** The receipt cannot be changed: a share that is set is shown as text, nothing is offered. */
  readonly disabled: boolean;
  readonly error: (field: string) => string | undefined;
  readonly onChange: (change: Partial<LineForm>) => void;
  /** The name of the line's category (null: none chosen) and the default private share it brings (null: none). */
  readonly accountName?: string | null;
  readonly categoryDefault?: CategoryDefault | null;
  /** The action that splits a private part off into a line of its own (`PrivateSplit`); absent where it is not offered. */
  readonly splitAction?: ReactNode;
}

/**
 * The private share of one expense line (ADR-0051 section 3): a switch, and when it is on the percentage, how it was determined, and
 * what follows for the books in figures (display only: the server splits the line when the receipt is booked). The default share of a
 * category fills `line.privateShare` when the category is chosen (`AmountBlock`); here a quiet hint says where a share comes from or that
 * the category has another one, and two actions save the share as the category's default or remove that default.
 */
export function PrivateShareFields({ index, line, result, currency, disabled, error, onChange, accountName = null, categoryDefault = null, splitAction }: PrivateShareFieldsProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const id = useId();
  const share = line.privateShare;
  const parsed = share === null ? undefined : parsePercentText(share.percent);
  const bp = parsed?.ok === true ? parsed.basisPoints : undefined;
  const complete = result !== undefined && result.complete && result.net !== null && result.tax !== null && result.gross !== null;
  const split = bp !== undefined && complete ? splitShare(result.net as number, result.tax as number, bp) : undefined;
  const refusal = error('privateShare');
  // Why the switch cannot be used stays in sight; what it does stands behind the "i".
  const blocked = line.asset !== null && share === null;
  const fromDefault = share !== null && share.fromDefault !== undefined && share.fromDefault === line.accountId;
  const sameAsDefault = categoryDefault !== null && bp === categoryDefault.bp;
  const defaultPercent = categoryDefault === null ? '' : i18n.percentBp(categoryDefault.bp);

  if (disabled) {
    if (share === null) return null;
    return (
      <div className={styles['asset']} data-testid="private-share-line">
        <p>
          <strong>{t('privateShare.readonly', { percent: share.percent })}</strong>
          {share.note.trim() !== '' && <> · {t('privateShare.readonly.note', { note: share.note })}</>}
        </p>
        {split !== undefined && <PrivateShareEffect split={split} currency={currency} />}
      </div>
    );
  }

  return (
    <div className={styles['asset']} data-testid="private-share-line">
      <div className="field-title">
        <label className={styles['toggle']}>
          <input
            type="checkbox"
            checked={share !== null}
            disabled={blocked}
            aria-describedby={`${id}-hint`}
            onChange={(event) => onChange({ privateShare: event.target.checked ? { percent: '', note: '' } : null })}
          />
          <span>{t('privateShare.toggle')}</span>
        </label>
        {!blocked && (
          <InfoTip id={`${id}-hint`} about={t('privateShare.toggle')}>
            {infoParts(t('privateShare.toggle.hint'), share === null ? undefined : t('privateShare.effect.hint'))}
          </InfoTip>
        )}
      </div>
      {blocked && (
        <p className="hint" id={`${id}-hint`}>
          {t('privateShare.blockedByAsset')}
        </p>
      )}
      {refusal !== undefined && (
        <p className="field-error" role="alert" data-testid="private-share-refusal">
          {refusal}
        </p>
      )}
      {share !== null && (
        <>
          <fieldset className={styles['fields']} aria-label={t('privateShare.group', { number: index + 1 })}>
            <TextField
              label={t('privateShare.percent')}
              value={share.percent}
              onChange={(event) => onChange({ privateShare: { percent: event.target.value, note: share.note } })}
              error={parsed !== undefined && !parsed.ok && share.percent.trim() !== '' ? t(`privateShare.error.${parsed.code}` as 'privateShare.error.invalid') : undefined}
              info={t('privateShare.percent.hint')}
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              name={`private-share-percent-${index}`}
              style={{ maxWidth: '10rem' }}
            />
            <TextField
              label={t('privateShare.note')}
              value={share.note}
              onChange={(event) => onChange({ privateShare: { percent: share.percent, note: event.target.value } })}
              info={t('privateShare.note.hint')}
              autoComplete="off"
              maxLength={200}
              name={`private-share-note-${index}`}
            />
            {bp !== 10_000 && (
              <div>
                {/* A note that came with the default of the category describes the share of the default, not the whole line. */}
                <button type="button" className="btn btn-sm" onClick={() => onChange({ privateShare: { percent: i18n.percentBp(10_000).replace(/\s*%/u, ''), note: share.fromDefault === undefined ? share.note : '' } })}>
                  {t('privateShare.all')}
                </button>
              </div>
            )}
          </fieldset>
          {split !== undefined && bp !== undefined && <PrivateShareEffect split={split} currency={currency} all={bp === 10_000} />}
          {fromDefault && (
            <p className="hint" data-testid="private-share-from-default">
              {t('privateShare.default.applied', { category: accountName ?? '' })} <Link to="/settings/categories">{t('categories.fromReceipt')}</Link>
            </p>
          )}
        </>
      )}
      {categoryDefault !== null && accountName !== null && !fromDefault && !sameAsDefault && (
        <p className="hint" data-testid="private-share-default-hint">
          {share === null ? t('privateShare.default.none', { category: accountName, percent: defaultPercent }) : t('privateShare.default.other', { category: accountName, percent: defaultPercent })}{' '}
          <Link to="/settings/categories">{t('categories.fromReceipt')}</Link>
        </p>
      )}
      {line.accountId !== null && accountName !== null && (
        <CategoryDefaultActions accountId={line.accountId} accountName={accountName} line={line} bp={bp} categoryDefault={categoryDefault} />
      )}
      {/* After the fields of the share: the keyboard goes from the switch to the percentage, past the explanations only. */}
      {splitAction !== undefined && <div>{splitAction}</div>}
    </div>
  );
}

function PrivateShareEffect({ split, currency, all = false }: { split: ReturnType<typeof splitShare>; currency: string; all?: boolean }) {
  const { t, money } = useI18n();
  return (
    <div aria-live="polite" data-testid="private-share-effect">
      <p>
        {all
          ? t('privateShare.effect.allPrivate')
          : t('privateShare.effect.business', { net: money(split.businessNet, currency), tax: money(split.businessTax, currency) })}
      </p>
      <p>{t('privateShare.effect.private', { amount: money(split.privateGross, currency) })}</p>
      {all && <p className="hint">{t('privateShare.effect.noCategory')}</p>}
    </div>
  );
}

/**
 * "Als Vorgabe für diese Kategorie speichern" and "Vorgabe entfernen": the two actions on the default of the line's category
 * (`account.set_private_share_default`). A default is for later receipts only; it changes no receipt that exists. Shown to a person who may
 * post (the scope of the command).
 */
function CategoryDefaultActions({ accountId, accountName, line, bp, categoryDefault }: { accountId: string; accountName: string; line: LineForm; bp: number | undefined; categoryDefault: CategoryDefault | null }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const id = useId();
  const allowed = useCan('ledger:post');
  const change = useCommandMutation('account.set_private_share_default', { onSuccess: () => client.invalidateQueries({ queryKey: ['command', 'account.list'] }) });
  if (!allowed) return null;
  const share = line.privateShare;
  const note = share === null ? '' : share.note.trim();
  const canSave = share !== null && bp !== undefined && bp > 0 && !change.isPending && (categoryDefault === null || categoryDefault.bp !== bp || categoryDefault.note !== note);
  if (share === null && categoryDefault === null) return null;
  return (
    <div className="stack-sm" data-testid="private-share-default-actions">
      <div className="cluster">
        {share !== null && (
          <button type="button" className="btn btn-sm" disabled={!canSave} aria-describedby={`${id}-help`} onClick={() => bp !== undefined && change.mutate({ accountId, shareBp: bp, note: note === '' ? null : note })}>
            {t('privateShare.default.save')}
          </button>
        )}
        {categoryDefault !== null && (
          <button type="button" className="btn btn-sm btn-quiet" disabled={change.isPending} aria-describedby={`${id}-help`} onClick={() => change.mutate({ accountId, shareBp: null })}>
            {t('privateShare.default.remove')}
          </button>
        )}
        <InfoTip id={`${id}-help`} about={t('privateShare.default.about')}>
          {t('privateShare.default.help', { category: accountName })}
        </InfoTip>
      </div>
      {change.isSuccess && (
        <p className="hint" role="status">
          {t(change.variables.shareBp === null ? 'privateShare.default.removed' : 'privateShare.default.saved', { category: accountName })}
        </p>
      )}
      {change.isError && <ErrorNotice error={change.error} />}
    </div>
  );
}
