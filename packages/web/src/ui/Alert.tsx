import type { ReactNode } from 'react';
import { describeError } from '../i18n/errors';
import { useI18n } from '../i18n';
import { Icon, type IconName } from './Icon';

type Kind = 'error' | 'warn' | 'ok' | 'info';

const ICON: Record<Kind, IconName> = { error: 'error', warn: 'warning', ok: 'check', info: 'info' };

/**
 * A message that stays on the screen. The kind is a word-free shape (icon) plus colour, and `title` says it in words.
 * Errors and warnings are announced at once (`role="alert"`), the rest politely (`role="status"`).
 */
export function Alert({ kind, title, children, id, live = true }: { kind: Kind; title?: ReactNode; children?: ReactNode; id?: string; live?: boolean }) {
  // `live={false}`: a notice that is part of the page, not an event: it is read in its place, not announced.
  const role = !live ? 'note' : kind === 'error' || kind === 'warn' ? 'alert' : 'status';
  return (
    <div className={`alert alert-${kind}`} role={role} {...(id !== undefined && { id })}>
      <Icon name={ICON[kind]} />
      <div className="alert-body">
        {title !== undefined && <strong>{title}</strong>}
        {children}
      </div>
    </div>
  );
}

/** Anything a request threw, as a message: the sentence, the server's own text when there is no translation, the reference of a 500. */
export function ErrorNotice({ error }: { error: unknown }) {
  const i18n = useI18n();
  const description = describeError(error, i18n);
  return (
    <Alert kind="error">
      <span>{description.message}</span>
      {description.detail !== undefined && <small className="mono">{description.detail}</small>}
      {description.ref !== undefined && (
        <small>
          {i18n.t('error.reference')}: <code>{description.ref}</code>
        </small>
      )}
    </Alert>
  );
}
