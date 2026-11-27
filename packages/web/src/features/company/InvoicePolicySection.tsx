import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { useActorLabel, type Policy } from '../invoices/reopen';

const POLICIES: readonly Policy[] = ['strict', 'until_released', 'with_warning'];
const DEFAULT_POLICY: Policy = 'until_released';

/**
 * "Rechnungen nach dem Ausstellen ändern" (ADR-0019): how strict MARIE is about reopening an issued invoice. Three policies
 * as a radio group, each with what it allows and what MARIE records; the default is marked; changing it needs a confirming
 * dialog and is itself logged (who, when, from, to), which the history below shows. The choice is not tax advice.
 */
export function InvoicePolicySection() {
  const { t, dateTime } = useI18n();
  const client = useQueryClient();
  const canChange = useCan('invoices:issue');
  const who = useActorLabel();
  const titleId = useId();
  const policy = useQuery(commandQuery('invoice_policy.get', { historyLimit: 20 }, 0));
  const [choice, setChoice] = useState<Policy | undefined>(undefined);
  const [confirming, setConfirming] = useState(false);
  const [saved, setSaved] = useState(false);
  const current = policy.data?.policy;
  const history = policy.data?.history ?? [];
  const picked = choice ?? current;
  const change = useMutation({
    mutationFn: (value: Policy) => callCommand('invoice_policy.set', { policy: value }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['command', 'invoice_policy.get'] });
      await client.invalidateQueries({ queryKey: ['command', 'invoice.get'] });
      setConfirming(false);
      setChoice(undefined);
      setSaved(true);
    },
  });

  return (
    <section className="card stack" aria-labelledby={titleId} data-testid="invoice-policy">
      <div className="stack-sm">
        <h2 id={titleId} className="h3">
          {t('policy.title')}
        </h2>
        <p className="muted">{t('policy.lead')}</p>
      </div>
      {policy.isError && <ErrorNotice error={policy.error} />}
      {current !== undefined && picked !== undefined && (
        <>
          <fieldset className="stack-sm" disabled={!canChange} style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="visually-hidden">{t('policy.title')}</legend>
            {POLICIES.map((value) => (
              <label key={value} className="check" data-testid={`policy-${value}`}>
                <input
                  type="radio"
                  name="invoice-policy"
                  value={value}
                  checked={picked === value}
                  onChange={() => {
                    setChoice(value);
                    setSaved(false);
                  }}
                />
                <span className="stack-sm">
                  <span>
                    <strong>{t(`policy.${value}.name`)}</strong>
                    {value === DEFAULT_POLICY && <span className="muted"> · {t('policy.default')}</span>}
                    {value === current && <span className="status status-posted"> {t('policy.current')}</span>}
                  </span>
                  <span className="muted">{t(`policy.${value}.body`)}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <div className="stack-sm">
            <h3 className="h4">{t('policy.always.title')}</h3>
            <ul>
              <li data-testid="policy-always-logged">{t('policy.always.logged')}</li>
              <li>{t('policy.always.never')}</li>
            </ul>
          </div>
          <Alert kind="info" live={false}>
            <span data-testid="policy-advice">{t('policy.advice')}</span>
          </Alert>
          {canChange && (
            <div className="cluster">
              <button type="button" className="btn btn-primary" disabled={picked === current} onClick={() => setConfirming(true)} data-testid="policy-save">
                {t('policy.change.save')}
              </button>
              {saved && (
                <span role="status" className="muted" data-testid="policy-saved">
                  {t('policy.saved')}
                </span>
              )}
            </div>
          )}
          <div className="stack-sm">
            <h3 className="h4">{t('policy.history')}</h3>
            {history.length === 0 ? (
              <p className="muted">{t('policy.history.empty')}</p>
            ) : (
              <ul data-testid="policy-history">
                {history.map((entry) => (
                  <li key={entry.changedAt}>{t('policy.history.line', { when: dateTime(entry.changedAt), from: t(`policy.${entry.previousPolicy}.name`), to: t(`policy.${entry.policy}.name`), who: who(entry.changedBy) })}</li>
                ))}
              </ul>
            )}
          </div>
          <Dialog
            open={confirming}
            onClose={() => setConfirming(false)}
            labelledBy={`${titleId}-confirm`}
            footer={
              <div className="cluster">
                <button type="button" className="btn btn-primary" disabled={change.isPending} onClick={() => change.mutate(picked)} data-testid="policy-confirm">
                  {t('policy.change.confirm')}
                </button>
                <button type="button" className="btn" onClick={() => setConfirming(false)}>
                  {t('common.cancel')}
                </button>
              </div>
            }
          >
            <div className="stack">
              <h2 id={`${titleId}-confirm`}>{t('policy.change.title')}</h2>
              <p>{t('policy.change.body', { from: t(`policy.${current}.name`), to: t(`policy.${picked}.name`) })}</p>
              {change.error !== null && <ErrorNotice error={change.error} />}
            </div>
          </Dialog>
        </>
      )}
    </section>
  );
}
