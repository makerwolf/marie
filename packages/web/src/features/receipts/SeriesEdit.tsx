import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { callCommand } from '../../api/client';
import { useI18n } from '../../i18n';
import { todayIso } from '../../i18n/format';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { Dialog } from '../../ui/Dialog';
import { TextField } from '../../ui/Field';
import type { SeriesDetail } from './seriesModel';
import styles from './Series.module.css';

function useRefresh(): () => Promise<void> {
  const client = useQueryClient();
  return async () => {
    await client.invalidateQueries({ queryKey: ['command', 'receipt_series.get'] });
    await client.invalidateQueries({ queryKey: ['command', 'receipt_series.list'] });
    await client.invalidateQueries({ queryKey: ['command', 'receipt.get'] });
  };
}

/** Name, description and end of a series. An empty end date takes the end back. */
export function EditPanel({ series, onClose }: { series: SeriesDetail; onClose: () => void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const refresh = useRefresh();
  const [name, setName] = useState(series.name);
  const [description, setDescription] = useState(series.description ?? '');
  const [end, setEnd] = useState(isoToInput(series.endDate));
  const [nameError, setNameError] = useState<string | undefined>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);
  const descriptionId = useId();
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const endParsed = end.trim() === '' ? null : parseDateText(end);
  const save = useMutation({
    mutationFn: () => {
      if (name.trim() === '') {
        setNameError(t('form.required'));
        throw new Error('name');
      }
      setNameError(undefined);
      return callCommand('receipt_series.update', {
        id: series.id,
        name: name.trim(),
        description: description.trim() === '' ? null : description.trim(),
        endDate: endParsed === null ? null : endParsed.ok ? endParsed.iso : series.endDate,
      });
    },
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (endParsed !== null && !endParsed.ok) return;
    save.mutate();
  };
  const serverError = save.error !== null && !(save.error instanceof Error && save.error.message === 'name') ? save.error : null;
  return (
    <form className={`card ${styles['form']}`} onSubmit={submit} noValidate data-testid="series-edit" aria-labelledby="series-edit-title">
      <h2 id="series-edit-title" className="h3" tabIndex={-1} ref={heading}>
        {t('series.edit.title')}
      </h2>
      {serverError !== null && <ErrorNotice error={serverError} />}
      <TextField label={t('series.form.name')} value={name} onChange={(event) => setName(event.target.value)} error={nameError} autoComplete="off" name="name" />
      <div className="field">
        <label htmlFor={descriptionId}>{t('series.form.description')}</label>
        <textarea id={descriptionId} className="input" rows={2} value={description} onChange={(event) => setDescription(event.target.value)} />
      </div>
      <DateField label={t('series.end')} hint={t('series.edit.end.hint')} text={end} onTextChange={setEnd} name="endDate" />
      <div className="cluster">
        <button type="submit" className="btn btn-primary" disabled={save.isPending} data-testid="series-edit-save">
          {t('series.edit.save')}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

/** "Serie beenden": sets the end to today after the person has read that no more receipts will be made. */
export function EndDialog({ series, open, onClose }: { series: SeriesDetail; open: boolean; onClose: () => void }) {
  const { t, date } = useI18n();
  const refresh = useRefresh();
  const titleId = useId();
  const today = todayIso();
  const end = useMutation({
    mutationFn: () => callCommand('receipt_series.update', { id: series.id, endDate: today }),
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  return (
    <Dialog open={open} onClose={onClose} labelledBy={titleId}>
      <div className="stack">
        <h2 id={titleId}>{t('series.end.title')}</h2>
        <p>{t('series.end.body', { date: date(today) })}</p>
        {end.error !== null && <ErrorNotice error={end.error} />}
        <div className="cluster">
          <button type="button" className="btn btn-danger" disabled={end.isPending} onClick={() => end.mutate()} data-testid="series-end-confirm">
            {t('series.end.confirm')}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
