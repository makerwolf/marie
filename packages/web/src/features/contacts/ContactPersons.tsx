import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { callCommand, type CommandInput, type CommandOutput } from '../../api/client';
import { commandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { Field, TextField } from '../../ui/Field';

type Person = CommandOutput<'contact_person.list'>['persons'][number];
type Input = CommandInput<'contact_person.create'>;

/** A person is shown by name, a shared inbox by its department. */
export const personLabel = (person: Pick<Person, 'name' | 'department'>): string => person.name ?? person.department ?? '';

const blank = (text: string): string | null => (text.trim() === '' ? null : text.trim());

/** The contact persons of a saved contact (ADR-0071): list, add, edit, archive and restore, delete after a question. */
export function ContactPersons({ contactId, canWrite }: { contactId: string; canWrite: boolean }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing] = useState<Person | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Person | null>(null);
  const query = useQuery(commandQuery('contact_person.list', { contactId, includeArchived: true }, 10_000));
  const refresh = async (): Promise<void> => {
    await client.invalidateQueries({ queryKey: ['command', 'contact_person.list'] });
    await client.invalidateQueries({ queryKey: ['command', 'contact.get'] });
    await client.invalidateQueries({ queryKey: ['command', 'contact.list'] });
  };
  const archive = useMutation({
    mutationFn: (person: Person) => callCommand(person.archivedAt === null ? 'contact_person.archive' : 'contact_person.restore', { id: person.id }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (person: Person) => callCommand('contact_person.delete', { id: person.id }),
    onSuccess: async () => {
      setDeleting(null);
      await refresh();
    },
  });

  const all = query.data?.persons ?? [];
  const rows = all.filter((person) => showArchived || person.archivedAt === null);
  const hasArchived = all.some((person) => person.archivedAt !== null);
  return (
    <section className="card stack" aria-labelledby="contact-persons">
      <h2 id="contact-persons" className="h3">
        {t('contactPersons.title')}
      </h2>
      {query.isError && <ErrorNotice error={query.error} />}
      {archive.error !== null && <ErrorNotice error={archive.error} />}
      {query.data !== undefined && rows.length === 0 && <p className="muted">{t('contactPersons.none')}</p>}
      {rows.length > 0 && (
        <ul className="stack" data-testid="contact-persons" role="list" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {rows.map((person) => {
            const name = personLabel(person);
            const uses = [person.forInvoices ? t('contactPersons.invoices') : null, person.forEstimates ? t('contactPersons.estimates') : null].filter((use) => use !== null);
            const details = [person.name === null ? null : person.department, person.function].filter((part) => part !== null);
            return (
              <li key={person.id} className="stack-sm">
                <div>
                  <strong>{name}</strong>
                  {person.archivedAt !== null && <span className="muted"> · {t('contacts.archived')}</span>}
                  {details.length > 0 && <div>{details.join(', ')}</div>}
                  {person.email !== null && (
                    <div>
                      <a href={`mailto:${person.email}`}>{person.email}</a>
                    </div>
                  )}
                  {person.phone !== null && <div>{person.phone}</div>}
                  {uses.length > 0 && <div className="muted">{t('contactPersons.usedFor', { uses: uses.join(', ') })}</div>}
                  {person.notes !== null && <div className="muted">{person.notes}</div>}
                </div>
                {canWrite && (
                  <div className="cluster">
                    <button type="button" className="btn btn-sm" aria-label={t('contactPersons.edit.label', { name })} onClick={() => setEditing(person)}>
                      {t('contactPersons.edit')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={archive.isPending}
                      aria-label={t(person.archivedAt === null ? 'contacts.archive.label' : 'contacts.restore.label', { name })}
                      onClick={() => archive.mutate(person)}
                    >
                      {t(person.archivedAt === null ? 'contacts.archive' : 'contacts.restore')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      aria-label={t('contactPersons.delete.label', { name })}
                      onClick={() => {
                        remove.reset();
                        setDeleting(person);
                      }}
                    >
                      {t('contactPersons.delete')}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {hasArchived && (
        <label className="check">
          <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />
          <span>{t('contacts.showArchived')}</span>
        </label>
      )}
      {canWrite && (
        <div className="cluster">
          <button type="button" className="btn" onClick={() => setEditing('new')}>
            {t('contactPersons.add')}
          </button>
        </div>
      )}
      <PersonDialog
        contactId={contactId}
        person={editing}
        onClose={() => setEditing(null)}
        onSaved={async () => {
          setEditing(null);
          await refresh();
        }}
      />
      <Dialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        labelledBy="contact-person-delete"
        footer={
          <div className="cluster">
            <button type="button" className="btn btn-danger" disabled={remove.isPending} onClick={() => deleting !== null && remove.mutate(deleting)}>
              {t('contactPersons.delete.yes')}
            </button>
            <button type="button" className="btn" onClick={() => setDeleting(null)}>
              {t('common.cancel')}
            </button>
          </div>
        }
      >
        <div className="stack">
          <h2 id="contact-person-delete" className="h3">
            {t('contactPersons.delete.title')}
          </h2>
          <p>{t('contactPersons.delete.confirm', { name: deleting === null ? '' : personLabel(deleting) })}</p>
          {remove.error !== null && <ErrorNotice error={remove.error} />}
        </div>
      </Dialog>
    </section>
  );
}

const FORM_ID = 'contact-person-form';

export function PersonDialog({ contactId, person, onClose, onSaved }: { contactId: string; person: Person | 'new' | null; onClose: () => void; onSaved: (personId: string) => Promise<void> }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={person !== null}
      onClose={onClose}
      labelledBy="contact-person-heading"
      backdropCloses={false}
      footer={
        <div className="cluster">
          <button type="submit" form={FORM_ID} className="btn btn-primary" disabled={busy}>
            {t('common.save')}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </div>
      }
    >
      {person !== null && (
        <div className="stack">
          <h2 id="contact-person-heading" className="h3">
            {t(person === 'new' ? 'contactPersons.add' : 'contactPersons.edit.title')}
          </h2>
          <PersonForm contactId={contactId} person={person === 'new' ? undefined : person} onSaved={onSaved} onBusyChange={setBusy} />
        </div>
      )}
    </Dialog>
  );
}

function PersonForm({ contactId, person, onSaved, onBusyChange }: { contactId: string; person: Person | undefined; onSaved: (personId: string) => Promise<void>; onBusyChange: (busy: boolean) => void }) {
  const { t } = useI18n();
  const [state, setState] = useState(() => ({
    name: person?.name ?? '',
    department: person?.department ?? '',
    function: person?.function ?? '',
    email: person?.email ?? '',
    phone: person?.phone ?? '',
    forInvoices: person?.forInvoices ?? false,
    forEstimates: person?.forEstimates ?? false,
    notes: person?.notes ?? '',
  }));
  const [showMissing, setShowMissing] = useState(false);
  const set = <K extends keyof typeof state>(key: K, value: (typeof state)[K]): void => setState((current) => ({ ...current, [key]: value }));
  const unnamed = state.name.trim() === '' && state.department.trim() === '';

  const save = useMutation({
    mutationFn: async () => {
      const fields: Omit<Input, 'contactId'> = {
        name: blank(state.name),
        department: blank(state.department),
        function: blank(state.function),
        email: blank(state.email),
        phone: blank(state.phone),
        forInvoices: state.forInvoices,
        forEstimates: state.forEstimates,
        notes: blank(state.notes),
      };
      if (person === undefined) return (await callCommand('contact_person.create', { ...fields, contactId })).person.id;
      return (await callCommand('contact_person.update', { ...fields, id: person.id })).person.id;
    },
    onSettled: () => onBusyChange(false),
    onSuccess: onSaved,
  });

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setShowMissing(true);
    if (unnamed) return;
    onBusyChange(true);
    save.mutate();
  };

  return (
    <form id={FORM_ID} className="stack" onSubmit={submit} noValidate data-testid="contact-person-form">
      {save.error !== null && <ErrorNotice error={save.error} />}
      <TextField
        label={t('contact.name')}
        value={state.name}
        onChange={(event) => set('name', event.target.value)}
        hint={t('contactPersons.name.hint')}
        error={showMissing && unnamed ? t('contactPersons.name.missing') : undefined}
        autoComplete="off"
        maxLength={200}
      />
      <TextField label={t('contactPersons.department')} value={state.department} onChange={(event) => set('department', event.target.value)} autoComplete="off" maxLength={200} />
      <TextField label={t('contactPersons.function')} value={state.function} onChange={(event) => set('function', event.target.value)} autoComplete="off" maxLength={200} />
      <TextField label={t('contact.email')} type="email" value={state.email} onChange={(event) => set('email', event.target.value)} autoComplete="off" maxLength={200} />
      <TextField label={t('contact.phone')} type="tel" value={state.phone} onChange={(event) => set('phone', event.target.value)} autoComplete="off" maxLength={50} />
      <fieldset>
        <legend>{t('contactPersons.defaults')}</legend>
        <div className="stack-sm">
          <label className="check">
            <input type="checkbox" checked={state.forInvoices} onChange={(event) => set('forInvoices', event.target.checked)} />
            <span>{t('contactPersons.invoices')}</span>
          </label>
          <label className="check">
            <input type="checkbox" checked={state.forEstimates} onChange={(event) => set('forEstimates', event.target.checked)} />
            <span>{t('contactPersons.estimates')}</span>
          </label>
        </div>
      </fieldset>
      <Field label={t('contact.notes')}>{(aria) => <textarea className="input" rows={2} {...aria} value={state.notes} onChange={(event) => set('notes', event.target.value)} maxLength={2000} />}</Field>
    </form>
  );
}
