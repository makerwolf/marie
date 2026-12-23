import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { Field } from '../../ui/Field';
import { PersonDialog, personLabel } from './ContactPersons';

/** "Ansprechperson" of a draft (ADR-0071): the contact's persons, none first, and a way to add one without leaving the editor. */
export function ContactPersonChoice({ contactId, value, onChange, disabled }: { contactId: string; value: string; onChange: (personId: string) => void; disabled: boolean }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const canAdd = useCan('contacts:write');
  const [adding, setAdding] = useState(false);
  const query = useQuery({ ...commandQuery('contact_person.list', { contactId, includeArchived: true }, 10_000), enabled: contactId !== '' });
  if (contactId === '') return null;
  // An archived person stays on the draft that names them, and can no longer be chosen afterwards.
  const persons = (query.data?.persons ?? []).filter((person) => person.archivedAt === null || person.id === value);
  return (
    <div className="stack-sm">
      {query.isError && <ErrorNotice error={query.error} />}
      <Field label={t('contactPersons.choice')}>
        {(aria) => (
          <select className="select" {...aria} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} data-testid="contact-person-choice">
            <option value="">{t('contactPersons.choice.none')}</option>
            {value !== '' && !persons.some((person) => person.id === value) && <option value={value}>{t('common.loading')}</option>}
            {persons.map((person) => (
              <option key={person.id} value={person.id}>
                {personLabel(person)}
                {person.archivedAt === null ? '' : ` (${t('contacts.archived')})`}
              </option>
            ))}
          </select>
        )}
      </Field>
      {!disabled && canAdd && (
        <div>
          <button type="button" className="btn btn-sm btn-quiet" onClick={() => setAdding(true)}>
            {t('contactPersons.choice.new')}
          </button>
        </div>
      )}
      <PersonDialog
        contactId={contactId}
        person={adding ? 'new' : null}
        onClose={() => setAdding(false)}
        onSaved={async (personId) => {
          setAdding(false);
          await client.invalidateQueries({ queryKey: ['command', 'contact_person.list'] });
          onChange(personId);
        }}
      />
    </div>
  );
}
