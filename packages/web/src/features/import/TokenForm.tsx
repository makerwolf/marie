import { useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n';
import { Alert } from '../../ui/Alert';
import { TextField } from '../../ui/Field';

/** Where a token may be typed: over HTTPS, or on the machine itself. Anything else sends it unencrypted. */
export function tokenMayTravel(place: { readonly protocol: string; readonly hostname: string }): boolean {
  return place.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]', '::1'].includes(place.hostname);
}

export type Place = { readonly protocol: string; readonly hostname: string };

/**
 * The form in which a person types the token of the old system in (the fetch of the export, the fetch of the company data). One place
 * for the rules: a password field without autocomplete or spellcheck; refused unless the page is served over HTTPS or from the machine itself;
 * the field is emptied before the token is handed on, so it lives in this variable of the event and in the request only. The token is never
 * put in a URL, a storage, a query key or the console: the caller must not keep it either (`gcTime: 0` and `reset()` for a mutation).
 */
export function TokenForm({ submitLabel, busy, onToken, where, testId }: { submitLabel: string; busy: boolean; onToken: (token: string) => void; where?: Place | undefined; testId: string }) {
  const { t } = useI18n();
  const [token, setToken] = useState('');
  const secure = tokenMayTravel(where ?? window.location);

  function submit(event: FormEvent): void {
    event.preventDefault();
    const value = token.trim();
    if (value === '' || !secure || busy) return;
    // The state is emptied before anything else happens.
    setToken('');
    onToken(value);
  }

  return (
    <form className="stack-sm" onSubmit={submit} data-testid={`${testId}-form`} noValidate>
      {!secure && (
        <Alert kind="warn" live={false}>
          <span data-testid={`${testId}-insecure`}>{t('import.fetch.insecure')}</span>
        </Alert>
      )}
      <TextField
        label={t('import.fetch.token')}
        hint={t('import.fetch.tokenHint')}
        type="password"
        name="sevdesk-token"
        autoComplete="off"
        spellCheck={false}
        autoCapitalize="none"
        value={token}
        disabled={busy || !secure}
        onChange={(event) => setToken(event.target.value)}
      />
      <div className="cluster">
        <button type="submit" className="btn btn-primary" disabled={token.trim() === '' || busy || !secure}>
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
