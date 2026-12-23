import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useCommandMutation, useCommandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';

/**
 * The contact persons of an import that was run before they came over (ADR-0071, section 6): adds what is missing and then lists the separate
 * contacts of those persons, each to be archived by hand when nothing names it.
 */
export function ContactPersonsCatchUp({ unsealed }: { unsealed: boolean }) {
  const { t } = useI18n();
  const canArchive = useCan('contacts:write');
  const [allowUnsealed, setAllowUnsealed] = useState(false);
  const found = useCommandQuery('import_draft.contact_persons', {});
  const add = useCommandMutation('import_draft.add_contact_persons', { onSuccess: () => found.refetch() });
  const archive = useCommandMutation('contact.archive', { onSuccess: () => found.refetch() });
  if (found.error !== null) return <ErrorNotice error={found.error} />;
  if (found.data === undefined) return null;
  const { missing, standalone } = found.data;
  const open = Object.values(missing).some((count) => count > 0);
  const added = add.data;
  if (!open && standalone.length === 0 && added === undefined) return null;
  const counts = (of: typeof missing) => (
    <ul className="muted">
      <li>{t('import.persons.count.persons', { count: of.persons })}</li>
      <li>{t('import.persons.count.addresses', { count: of.addresses })}</li>
      <li>{t('import.persons.count.eInvoiceAddresses', { count: of.eInvoiceAddresses })}</li>
      <li>{t('import.persons.count.buyerReferences', { count: of.buyerReferences })}</li>
    </ul>
  );
  return (
    <section className="card stack" aria-labelledby="import-persons" data-testid="import-persons">
      <h3 id="import-persons" className="h4">
        {t('import.persons.title')}
      </h3>
      {added !== undefined && (
        <Alert kind="ok" title={t('import.persons.added')}>
          {counts(added)}
        </Alert>
      )}
      {open && (
        <>
          <p>{t('import.persons.body')}</p>
          {counts(missing)}
          {unsealed && (
            <label className="check">
              <input type="checkbox" checked={allowUnsealed} onChange={(event) => setAllowUnsealed(event.target.checked)} />
              <span>{t('import.run.unsealed.label')}</span>
            </label>
          )}
          <div>
            <button type="button" className="btn" disabled={add.isPending || (unsealed && !allowUnsealed)} onClick={() => add.mutate(unsealed ? { allowUnsealed: true } : {})} data-testid="import-persons-add">
              {t('import.persons.button')}
            </button>
          </div>
          {add.error !== null && <ErrorNotice error={add.error} />}
        </>
      )}
      {standalone.length > 0 && (
        <div className="stack-sm">
          <p>{t('import.persons.standalone')}</p>
          {archive.error !== null && <ErrorNotice error={archive.error} />}
          <ul className="stack-sm">
            {standalone.map((person) => (
              <li key={person.contactId}>
                <Link to="/contacts/$contactId" params={{ contactId: person.contactId }}>
                  {person.name}
                </Link>{' '}
                <span className="muted">{t('import.persons.of', { name: person.organisationName })}</span>
                {person.usedByDocument || person.usedByArchive ? (
                  <p className="muted">{t(person.usedByDocument ? 'import.persons.stays.document' : 'import.persons.stays.archive')}</p>
                ) : (
                  canArchive && (
                    <div>
                      <button type="button" className="btn" disabled={archive.isPending} aria-label={t('contacts.archive.label', { name: person.name })} onClick={() => archive.mutate({ id: person.contactId, archived: true })}>
                        {t('contacts.archive')}
                      </button>
                    </div>
                  )
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
