import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Field } from '../../ui/Field';
import { readPickedFile } from '../receipts/seriesForm';
import type { BookingFileState } from './bookingFileModel';

const MAX_BYTES = 5 * 1024 * 1024;

interface Picked {
  readonly fileName: string | null;
  readonly contentBase64: string;
}

const base64OfText = (text: string): string => {
  let binary = '';
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
};

/** `A`, `B`, … as in a spreadsheet. */
const columnName = (index: number): string => (index < 26 ? String.fromCharCode(65 + index) : `${String.fromCharCode(64 + Math.floor(index / 26))}${String.fromCharCode(65 + (index % 26))}`);

/** Upload of the office's chart of accounts: choose a file or paste the list, look at what was read, take it over. */
export function ChartUpload({ state, onDone }: { state: BookingFileState; onDone: () => void }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [program, setProgram] = useState(state.chart?.program ?? state.programs[0]?.key ?? '');
  const [pasted, setPasted] = useState('');
  const [picked, setPicked] = useState<Picked | null>(null);
  const [tooLarge, setTooLarge] = useState(false);
  const read = useMutation<CommandOutput<'booking_file.read_chart'>, Error, Picked & { columns?: { number: number; name: number } }>({ mutationFn: (file) => callCommand('booking_file.read_chart', file) });
  const store = useMutation({
    mutationFn: ({ file, columns }: { file: Picked; columns: { number: number; name: number } | null }) => callCommand('booking_file.set_chart', { program, ...file, ...(columns !== null && { columns }) }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['command', 'booking_file.get'] });
      await client.invalidateQueries({ queryKey: ['command', 'booking_file.preview'] });
      onDone();
    },
  });

  const look = (file: Picked): void => {
    setPicked(file);
    store.reset();
    read.mutate(file);
  };
  const pick = async (file: File): Promise<void> => {
    setTooLarge(file.size > MAX_BYTES);
    if (file.size > MAX_BYTES) return;
    const { name, contentBase64 } = await readPickedFile(file);
    look({ fileName: name, contentBase64 });
  };

  const found = read.data;
  const columnSelect = (which: 'number' | 'name') =>
    found?.columns != null && (
      <Field label={t(`bookingFile.upload.column.${which}`)}>
        {(aria) => (
          <select
            className="select"
            {...aria}
            value={found.columns?.[which] ?? 0}
            disabled={read.isPending}
            onChange={(event) => {
              if (picked !== null && found.columns !== null) read.mutate({ ...picked, columns: { ...found.columns, [which]: Number(event.target.value) } });
            }}
          >
            {Array.from({ length: found.columnCount }, (_, index) => (
              <option key={index} value={index}>
                {t('bookingFile.upload.column.option', { column: columnName(index), example: found.sample.map((row) => row[index] ?? '').find((cell) => cell !== '') ?? '–' })}
              </option>
            ))}
          </select>
        )}
      </Field>
    );

  return (
    <div className="stack" data-testid="chart-upload">
      <p>{t('bookingFile.upload.lead')}</p>
      {state.programs.length > 1 && (
        <Field label={t('bookingFile.upload.program')}>
          {(aria) => (
            <select className="select" {...aria} value={program} onChange={(event) => setProgram(event.target.value)}>
              {state.programs.map(({ key, name }) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          )}
        </Field>
      )}
      <div>
        <input
          ref={input}
          type="file"
          className="visually-hidden"
          tabIndex={-1}
          accept=".xlsx,.csv,.txt"
          aria-label={t('bookingFile.upload.choose')}
          data-testid="chart-file"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file !== undefined) void pick(file);
          }}
        />
        <button type="button" className="btn" disabled={read.isPending} onClick={() => input.current?.click()}>
          {t('bookingFile.upload.choose')}
        </button>
      </div>
      <details>
        <summary>{t('bookingFile.upload.paste')}</summary>
        <div className="stack-sm">
          <Field label={t('bookingFile.upload.paste.label')} hint={t('bookingFile.upload.paste.hint')}>
            {(aria) => <textarea className="input" rows={6} {...aria} value={pasted} onChange={(event) => setPasted(event.target.value)} />}
          </Field>
          <div>
            <button type="button" className="btn" disabled={pasted.trim() === '' || read.isPending} onClick={() => look({ fileName: null, contentBase64: base64OfText(pasted) })}>
              {t('bookingFile.upload.paste.read')}
            </button>
          </div>
        </div>
      </details>

      {tooLarge && <Alert kind="error">{t('error.domain.chart_file_too_large')}</Alert>}
      {read.isPending && (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      )}
      {read.isError && <ErrorNotice error={read.error} />}
      {found !== undefined && picked !== null && !tooLarge && (
        <div className="stack" data-testid="chart-found">
          <p role="status">
            <strong>{t('bookingFile.upload.found', { count: found.accountCount })}</strong> {found.duplicates > 0 && t('bookingFile.upload.duplicates', { count: found.duplicates })}
          </p>
          {columnSelect('number')}
          {columnSelect('name')}
          <div className="table-wrap" role="region" tabIndex={0} aria-label={t('bookingFile.upload.sample')}>
            <table>
              <caption className="visually-hidden">{t('bookingFile.upload.sample')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('bookingFile.upload.number')}</th>
                  <th scope="col">{t('bookingFile.upload.name')}</th>
                </tr>
              </thead>
              <tbody>
                {found.accounts.map((account) => (
                  <tr key={account.number}>
                    <td className="mono">{account.number}</td>
                    <td>{account.name}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {found.accountCount > found.accounts.length && <p className="muted">{t('bookingFile.upload.more', { count: found.accountCount - found.accounts.length })}</p>}
          {state.chart !== null && <p>{t('bookingFile.upload.replaces')}</p>}
          {store.isError && <ErrorNotice error={store.error} />}
          <div>
            <button type="button" className="btn btn-primary" disabled={store.isPending || read.isPending} onClick={() => store.mutate({ file: picked, columns: found.columns })}>
              {t('bookingFile.upload.take')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
