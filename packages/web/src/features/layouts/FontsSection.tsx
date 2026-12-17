import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/errors';
import { callCommand, type CommandOutput } from '../../api/client';
import { uploadLogo } from '../../api/files';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n, type MessageKey } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { Field, TextField } from '../../ui/Field';
import styles from './Layouts.module.css';

type Font = CommandOutput<'font.list'>['fonts'][number];
const STYLES = ['regular', 'bold', 'italic', 'boldItalic'] as const;
type Style = (typeof STYLES)[number];
const FILE_PROBLEMS = new Set(['font_unreadable', 'font_variable', 'font_collection', 'font_embedding_restricted', 'font_bitmap_only', 'font_no_subsetting', 'font_characters_missing', 'font_file_too_large']);

/** What the server appends to the message of a font file problem: a JSON object with the style and the characters that are missing. */
function detailsOf(message: string): { style?: string; missing?: string } {
  const match = /(\{[^{}]*\})\s*$/u.exec(message);
  if (match?.[1] === undefined) return {};
  try {
    return JSON.parse(match[1]) as { style?: string; missing?: string };
  } catch {
    return {};
  }
}

/**
 * Settings, Layouts: the fonts a person uploaded (ADR-0050 slice 6). The list is for everyone who may see layouts; adding and deleting need `invoices:write`.
 * MARIE reads the technical embedding flags of the files; the statement that the licence allows the use is the person's (the checkbox).
 */
export function FontsSection() {
  const { t } = useI18n();
  const canWrite = useCan('invoices:write');
  const list = useQuery(commandQuery('font.list', {}, 0));
  const [deleting, setDeleting] = useState<Font | undefined>(undefined);
  const fonts = list.data?.fonts ?? [];
  const styleName = (style: Style): string => t(`layouts.fonts.style.${style}`);
  return (
    <section className="stack" aria-labelledby="layout-fonts-title" data-testid="fonts-section">
      <h2 id="layout-fonts-title">{t('layouts.fonts.title')}</h2>
      <p className="muted">{t('layouts.fonts.lead')}</p>
      {list.isError && <ErrorNotice error={list.error} />}
      {list.isPending && (
        <p role="status" className="muted">
          {t('layouts.fonts.loading')}
        </p>
      )}
      {list.data !== undefined && fonts.length === 0 && <p className="muted">{t('layouts.fonts.none')}</p>}
      {fonts.length > 0 && (
        <div className="table-wrap">
          <table data-testid="fonts-table">
            <caption className="visually-hidden">{t('layouts.fonts.caption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('layouts.fonts.col.name')}</th>
                <th scope="col">{t('layouts.fonts.col.styles')}</th>
                <th scope="col">{t('layouts.fonts.col.scripts')}</th>
                <th scope="col">{t('layouts.fonts.col.figures')}</th>
                <th scope="col">{t('layouts.fonts.col.usedBy')}</th>
                {canWrite && <th scope="col">{t('layouts.col.actions')}</th>}
              </tr>
            </thead>
            <tbody>
              {fonts.map((font) => (
                <tr key={font.id} data-font={font.id}>
                  <th scope="row">
                    <span className={styles['nameCell']}>{font.name}</span>
                  </th>
                  <td>{STYLES.filter((style) => font.styles.includes(style)).map(styleName).join(', ')}</td>
                  <td>{font.scripts.map((script) => (script === 'latin' || script === 'latin-ext' || script === 'greek' || script === 'cyrillic' ? t(`layouts.script.${script}`) : script)).join(', ')}</td>
                  <td>{font.tabularFigures ? t('layouts.fonts.figures.tabular') : t('layouts.fonts.figures.other')}</td>
                  <td>{font.usedBy.length === 0 ? t('layouts.fonts.usedBy.none') : font.usedBy.map((layout) => layout.name).join(', ')}</td>
                  {canWrite && (
                    <td>
                      <span className={styles['actions']}>
                        <button type="button" className="btn btn-sm btn-danger" aria-label={t('layouts.fonts.action.delete', { name: font.name })} onClick={() => setDeleting(font)}>
                          {t('layouts.delete')}
                        </button>
                      </span>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {canWrite && <NewFontForm />}
      {deleting !== undefined && <DeleteFontDialog font={deleting} onClose={() => setDeleting(undefined)} />}
    </section>
  );
}

/** The queries that show fonts: the list here and the options of the layout editor. */
function useFontsChanged(): () => Promise<void> {
  const client = useQueryClient();
  return async () => {
    await client.invalidateQueries({ queryKey: ['command', 'font.list'] });
    await client.invalidateQueries({ queryKey: ['command', 'layout.options'] });
    await client.invalidateQueries({ queryKey: ['command', 'layout.list'] });
  };
}

/** A problem with one file in words, naming the file and the style; undefined when the error is no such problem. */
function fileProblemWords(error: unknown, files: Partial<Record<Style, File>>, i18n: ReturnType<typeof useI18n>): string | undefined {
  if (!(error instanceof ApiError) || error.code === undefined || !FILE_PROBLEMS.has(error.code)) return undefined;
  const details = detailsOf(error.message);
  const style = STYLES.find((candidate) => candidate === details.style);
  const file = style === undefined ? undefined : files[style];
  const which = style === undefined ? '' : file === undefined ? i18n.t('layouts.fonts.error.fileOfStyle', { style: i18n.t(`layouts.fonts.style.${style}`) }) : i18n.t('layouts.fonts.error.file', { name: file.name, style: i18n.t(`layouts.fonts.style.${style}`) });
  return i18n.t(`layouts.fonts.error.${error.code}` as MessageKey, { file: which, chars: [...(details.missing ?? '')].map((char) => (char === ' ' ? i18n.t('layouts.fonts.error.nbsp') : char)).join(' ') });
}

function NewFontForm() {
  const i18n = useI18n();
  const { t } = i18n;
  const changed = useFontsChanged();
  const formId = useId();
  const [name, setName] = useState('');
  const [files, setFiles] = useState<Partial<Record<Style, File>>>({});
  const [confirmed, setConfirmed] = useState(false);
  const [done, setDone] = useState<string | undefined>(undefined);
  // A new key empties the file inputs after a font was made (a file input cannot be set from a value).
  const [round, setRound] = useState(0);
  const lastFiles = useRef<Partial<Record<Style, File>>>({});
  const create = useMutation({
    mutationFn: async () => {
      const picked = files;
      lastFiles.current = picked;
      const ids: Partial<Record<Style, string>> = {};
      for (const style of STYLES) {
        const file = picked[style];
        if (file === undefined) continue;
        try {
          ids[style] = await uploadLogo(file, 'font');
        } catch (error) {
          // A file the server does not take as a font file: say which one.
          if (error instanceof ApiError && (error.code === 'unsupported_file_type' || error.code === 'file_too_large' || error.code === 'empty_file')) {
            throw new ApiError(error.status, { reason: error.reason, code: error.code === 'file_too_large' ? 'font_file_too_large' : 'font_unreadable', message: `${error.message} ${JSON.stringify({ style })}` });
          }
          throw error;
        }
      }
      return callCommand('font.create', {
        name: name.trim(),
        regularFileId: ids.regular as string,
        ...(ids.bold !== undefined && { boldFileId: ids.bold }),
        ...(ids.italic !== undefined && { italicFileId: ids.italic }),
        ...(ids.boldItalic !== undefined && { boldItalicFileId: ids.boldItalic }),
        licenceConfirmed: confirmed,
      });
    },
    onSuccess: async (font) => {
      await changed();
      setDone(font.name);
      setName('');
      setFiles({});
      setConfirmed(false);
      setRound((value) => value + 1);
    },
  });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setDone(undefined);
    if (name.trim() !== '' && files.regular !== undefined && confirmed) create.mutate();
  };
  const words = create.error === null ? undefined : fileProblemWords(create.error, lastFiles.current, i18n);
  return (
    <form className="stack" noValidate onSubmit={submit} data-testid="font-new-form" aria-labelledby={`${formId}-title`}>
      <h3 id={`${formId}-title`}>{t('layouts.fonts.new.title')}</h3>
      {done !== undefined && (
        <Alert kind="ok">
          <span data-testid="font-new-done">{t('layouts.fonts.new.done', { name: done })}</span>
        </Alert>
      )}
      {create.error !== null && (words !== undefined ? <Alert kind="error">{words}</Alert> : <ErrorNotice error={create.error} />)}
      <TextField label={t('layouts.fonts.new.name')} value={name} maxLength={80} required onChange={(event) => setName(event.target.value)} />
      {STYLES.map((style) => (
        <Field key={`${round}-${style}`} label={t(`layouts.fonts.style.${style}`)} hint={style === 'regular' ? t('layouts.fonts.new.filesHint') : undefined}>
          {(aria) => (
            <input
              {...aria}
              type="file"
              accept=".ttf,.otf,font/ttf,font/otf"
              required={style === 'regular'}
              data-testid={`font-file-${style}`}
              onChange={(event) => {
                const file = event.target.files?.[0];
                setFiles((current) => {
                  const { [style]: _drop, ...rest } = current;
                  return file === undefined ? rest : { ...rest, [style]: file };
                });
              }}
            />
          )}
        </Field>
      ))}
      <label className="check">
        <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} aria-describedby={`${formId}-licence`} />
        <span>{t('layouts.fonts.new.licence')}</span>
      </label>
      <p className="hint" id={`${formId}-licence`}>
        {t('layouts.fonts.new.licenceHint')}
      </p>
      <div className="cluster">
        <button type="submit" className="btn btn-primary" disabled={create.isPending || name.trim() === '' || files.regular === undefined || !confirmed}>
          {create.isPending ? t('layouts.fonts.new.working') : t('layouts.fonts.new.submit')}
        </button>
      </div>
    </form>
  );
}

function DeleteFontDialog({ font, onClose }: { font: Font; onClose: () => void }) {
  const { t, locale } = useI18n();
  const titleId = useId();
  const changed = useFontsChanged();
  const remove = useMutation({
    mutationFn: () => callCommand('font.delete', { id: font.id }),
    onSuccess: async () => {
      await changed();
      onClose();
    },
  });
  const inUse = font.usedBy.length > 0;
  return (
    <Dialog open onClose={onClose} labelledBy={titleId}>
      <div className="stack">
        <h2 id={titleId}>{t('layouts.fonts.delete.title', { name: font.name })}</h2>
        {inUse ? <Alert kind="warn">{t('layouts.fonts.delete.inUse', { layouts: font.usedBy.map((layout) => (locale === 'en' ? `“${layout.name}”` : `„${layout.name}“`)).join(', ') })}</Alert> : <p>{t('layouts.fonts.delete.body')}</p>}
        {remove.error !== null && <ErrorNotice error={remove.error} />}
        <div className="cluster">
          <button type="button" className="btn btn-danger" disabled={remove.isPending || inUse} onClick={() => remove.mutate()}>
            {t('layouts.fonts.delete.confirm')}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            {t('layouts.cancel')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
