import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/errors';
import { callCommand, type CommandOutput } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { Field } from '../../ui/Field';
import { isAddress, joinAddresses, parseAddresses } from './model';

type Defaults = CommandOutput<'document.send.defaults'>;
type Choice = Defaults['choices'][number];
type Target = 'to' | 'cc';

/** "Per E-Mail senden": the button and its dialog, for an issued invoice, cancellation or estimate. Not shown without `documents:send`. */
export function SendAction({ id, number, kind }: { id: string; number: string | null; kind: 'invoice' | 'cancellation' | 'estimate' }) {
  const { t } = useI18n();
  const canSend = useCan('documents:send');
  const [open, setOpen] = useState(false);
  if (!canSend) return null;
  return (
    <>
      <button type="button" className="btn" onClick={() => setOpen(true)} data-testid="send-document">
        {t('send.button')}
      </button>
      {open && <SendDialog id={id} number={number ?? ''} kind={kind} onClose={() => setOpen(false)} />}
    </>
  );
}

function SendDialog({ id, number, kind, onClose }: { id: string; number: string; kind: 'invoice' | 'cancellation' | 'estimate'; onClose: () => void }) {
  const { t } = useI18n();
  const titleId = useId();
  const defaults = useQuery(commandQuery('document.send.defaults', { id }, 0));
  return (
    <Dialog open onClose={onClose} labelledBy={titleId} wide>
      <div className="stack">
        <h2 id={titleId}>{t('send.title', { number })}</h2>
        {defaults.isError && <ErrorNotice error={defaults.error} />}
        {defaults.data === undefined && !defaults.isError && (
          <p role="status" className="muted">
            {t('send.loading')}
          </p>
        )}
        {defaults.data !== undefined && !defaults.data.mailConfigured && <NotConfigured onClose={onClose} />}
        {defaults.data !== undefined && defaults.data.mailConfigured && <SendForm id={id} kind={kind} defaults={defaults.data} onClose={onClose} />}
        {defaults.data !== undefined && !defaults.data.mailConfigured && (
          <div>
            <button type="button" className="btn" onClick={onClose}>
              {t('common.close')}
            </button>
          </div>
        )}
      </div>
    </Dialog>
  );
}

function NotConfigured({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const canSetUp = useCan('mail_settings:read');
  return (
    <Alert kind="warn" live={false} title={t('send.notConfigured')}>
      {canSetUp ? (
        <Link to="/settings/mail" onClick={onClose} data-testid="send-setup-link">
          {t('send.notConfigured.link')}
        </Link>
      ) : (
        <span data-testid="send-ask-owner">{t('send.notConfigured.ask')}</span>
      )}
    </Alert>
  );
}

function addressError(text: string, mandatory: boolean, t: ReturnType<typeof useI18n>['t']): string | undefined {
  const list = parseAddresses(text);
  if (list.length === 0) return mandatory ? t('send.to.required') : undefined;
  if (list.length > 10) return t('send.addresses.max');
  const bad = list.filter((address) => !isAddress(address));
  return bad.length > 0 ? t('send.addresses.invalid', { list: bad.join(', ') }) : undefined;
}

/** Which rule gave the recipients, said unless it is the plain case (the contact's e-mail address, no copy). */
function proposalText(defaults: Defaults, t: ReturnType<typeof useI18n>['t']): string | undefined {
  const source = defaults.toSource;
  if (source === null || (source === 'contact' && defaults.cc.length === 0)) return undefined;
  const key =
    source === 'e_invoice_address' ? 'send.proposed.eInvoice'
    : source === 'marked_persons' ? 'send.proposed.marked'
    : source === 'document_person' ? 'send.proposed.documentPerson'
    : 'send.proposed.contact';
  return defaults.cc.length === 0 ? t(key) : `${t(key)} ${t('send.proposed.cc')}`;
}

/** The addresses of the contact and its persons that stand in neither field: one button adds to "An", a second one to "Kopie". */
function Choices({ choices, onAdd }: { choices: readonly Choice[]; onAdd: (choice: Choice, target: Target, button: HTMLButtonElement) => void }) {
  const { t } = useI18n();
  const titleId = useId();
  return (
    <div className="stack-sm" data-testid="send-choices">
      <p id={titleId} className="muted">
        {t('send.choices')}
      </p>
      <ul className="send-choices stack" aria-labelledby={titleId}>
        {choices.map((choice) => {
          const name = choice.detail === null ? choice.label : `${choice.label} (${choice.detail})`;
          return (
            <li key={choice.email} className="cluster send-choice">
              <button type="button" className="btn btn-sm" data-target="to" aria-label={t('send.choice.to', { name, address: choice.email })} onClick={(event) => onAdd(choice, 'to', event.currentTarget)}>
                + {name}
              </button>
              <button type="button" className="btn btn-sm" data-target="cc" aria-label={t('send.choice.cc', { name, address: choice.email })} onClick={(event) => onAdd(choice, 'cc', event.currentTarget)}>
                {t('send.choice.ccShort')}
              </button>
              <span className="muted send-choice-address">{choice.email}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function SendForm({ id, kind, defaults, onClose }: { id: string; kind: 'invoice' | 'cancellation' | 'estimate'; defaults: Defaults; onClose: () => void }) {
  const { t, locale } = useI18n();
  const client = useQueryClient();
  const formId = useId();
  const [to, setTo] = useState(joinAddresses(defaults.to));
  const [cc, setCc] = useState(joinAddresses(defaults.cc));
  const [subject, setSubject] = useState(defaults.subject);
  const [body, setBody] = useState(defaults.body);
  const [ticked, setTicked] = useState<readonly string[]>([]);
  const [showErrors, setShowErrors] = useState(false);
  const allTicked = defaults.warnings.every((warning) => ticked.includes(warning.id));

  const send = useMutation({
    mutationFn: () =>
      callCommand('document.send', {
        id,
        to: parseAddresses(to),
        cc: parseAddresses(cc),
        subject: subject.trim(),
        body: body.trim(),
        acknowledgedWarnings: defaults.warnings.map((warning) => warning.id),
      }),
    onSuccess: async () => {
      for (const key of ['invoice.get', 'invoice.list', 'invoice.history', 'file_access.list', 'estimate.get', 'estimate.list']) await client.invalidateQueries({ queryKey: ['command', key] });
      onClose();
    },
  });
  const toRef = useRef<HTMLInputElement>(null);
  const ccRef = useRef<HTMLInputElement>(null);
  const [added, setAdded] = useState('');
  const used = new Set([...parseAddresses(to), ...parseAddresses(cc)].map((address) => address.toLowerCase()));
  const unused = defaults.choices.filter((choice) => !used.has(choice.email.toLowerCase()));
  const append = (text: string, address: string): string => {
    const before = text.trim().replace(/[,;]$/u, '');
    return before === '' ? address : `${before}, ${address}`;
  };
  const add = (choice: Choice, target: Target, button: HTMLButtonElement): void => {
    // The row goes away with the click: the keyboard moves to the same button of the next row, else the one before, else the field.
    const row = button.closest('li');
    const next = (row?.nextElementSibling ?? row?.previousElementSibling)?.querySelector<HTMLButtonElement>(`button[data-target="${target}"]`);
    (next ?? (target === 'to' ? toRef : ccRef).current)?.focus();
    (target === 'to' ? setTo : setCc)((text) => append(text, choice.email));
    setAdded(t(target === 'to' ? 'send.choice.addedTo' : 'send.choice.addedCc', { address: choice.email }));
  };
  const proposal = proposalText(defaults, t);
  const toError = addressError(to, true, t);
  const ccError = addressError(cc, false, t);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setShowErrors(true);
    if (toError !== undefined || ccError !== undefined || subject.trim() === '' || body.trim() === '' || !allTicked) return;
    send.mutate();
  };
  const failed = send.error instanceof ApiError && send.error.code === 'mail_failed' ? send.error : undefined;

  return (
    <form className="stack" onSubmit={submit} noValidate data-testid="send-form">
      <Field label={t('send.to')} hint={t('send.addresses.hint')} error={showErrors ? toError : undefined}>
        {(aria) => <input ref={toRef} className="input" {...aria} value={to} onChange={(event) => setTo(event.target.value)} autoComplete="off" spellCheck={false} data-testid="send-to" />}
      </Field>
      <Field label={t('send.cc')} hint={t('send.addresses.hint')} error={showErrors ? ccError : undefined}>
        {(aria) => <input ref={ccRef} className="input" {...aria} value={cc} onChange={(event) => setCc(event.target.value)} autoComplete="off" spellCheck={false} data-testid="send-cc" />}
      </Field>
      {proposal !== undefined && (
        <p className="muted" data-testid="send-proposal">
          {proposal}
        </p>
      )}
      {unused.length > 0 && <Choices choices={unused} onAdd={add} />}
      <p className="visually-hidden" role="status">
        {added}
      </p>
      <Field label={t('send.subject')} error={showErrors && subject.trim() === '' ? t('form.required') : undefined}>
        {(aria) => <input className="input" {...aria} value={subject} maxLength={300} onChange={(event) => setSubject(event.target.value)} data-testid="send-subject" />}
      </Field>
      <Field label={t('send.body')} error={showErrors && body.trim() === '' ? t('form.required') : undefined}>
        {(aria) => <textarea className="input" {...aria} rows={8} value={body} maxLength={20_000} onChange={(event) => setBody(event.target.value)} data-testid="send-body" />}
      </Field>
      <p className="muted" data-testid="send-attachment">
        {t('send.attachment', { name: defaults.attachmentName })}
      </p>
      {defaults.warnings.length > 0 && (
        <fieldset className="stack-sm" data-testid="send-warnings">
          <legend>{t('send.warnings.title')}</legend>
          {defaults.warnings.map((warning) => (
            <label key={warning.id} className="cluster" htmlFor={`${formId}-${warning.id}`}>
              <input
                id={`${formId}-${warning.id}`}
                type="checkbox"
                checked={ticked.includes(warning.id)}
                onChange={(event) => setTicked((current) => (event.target.checked ? [...current, warning.id] : current.filter((entry) => entry !== warning.id)))}
              />
              <span>{warning.message[locale] ?? warning.message['en'] ?? warning.messageKey}</span>
            </label>
          ))}
        </fieldset>
      )}
      {kind !== 'estimate' && <p className="muted">{t('send.left')}</p>}
      {failed !== undefined ? (
        <Alert kind="error" title={t('send.failed')}>
          <small className="mono" data-testid="send-failed-text">
            {t('send.failed.server', { text: failed.message })}
          </small>
        </Alert>
      ) : (
        send.error !== null && <ErrorNotice error={send.error} />
      )}
      <div className="cluster">
        <button type="submit" className="btn btn-primary" disabled={send.isPending || !allTicked} data-testid="confirm-send">
          {send.isPending ? t('send.sending') : t('send.confirm')}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}
