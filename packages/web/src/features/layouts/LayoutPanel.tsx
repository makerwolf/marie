import { useEffect, useId, useState } from 'react';
import { uploadLogo } from '../../api/files';
import { useI18n, type MessageKey } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { Field } from '../../ui/Field';
import { CheckInput, Group, NumberInput, SelectInput, SignButton, type Choice } from './controls';
import { FooterEditor } from './FooterEditor';
import { PositionControl } from './FreeControls';
import { freeBoxOf, startBox, withFree, withoutFree, type Box, type Target } from './freePosition';
import { columnName, contrastOnWhite, deviationColumns, moved, paperSettings, problemAt, problemWords, withDeviation, withPaperSettings, type FollowingPages, type Layout, type LayoutOptions, type PageFrame, type Place, type Problem, type Side, type Working } from './model';
import styles from './Layouts.module.css';

const HEX = /^#[0-9a-fA-F]{6}$/u;

/**
 * The properties of a layout, grouped. It edits the working copy through `onChange`; it decides nothing: ranges, fonts and the rest come
 * from `layout.options`, and what is wrong is what the server's check says (`problems`).
 */
export function LayoutPanel({ working, options, problems, frames = [], pageWidthMm = 210, kind = '', disabled: disabledAll, onChange }: { working: Working; kind?: string; options: LayoutOptions; problems: readonly Problem[]; frames?: readonly PageFrame[]; pageWidthMm?: number; disabled: boolean; onChange: (next: Working) => void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { layout } = working;
  // With a document kind chosen only its table columns change; every other group is shown, but fixed.
  const kindMode = kind !== '';
  const disabled = disabledAll || kindMode;
  // A letter paper replaces logo, contact block and footer: those groups show it and stay fixed while one is set (ADR-0050 slice 6).
  const paperSet = working.letterPaperFileId !== null;
  const paper = paperSettings(layout);
  const headDisabled = disabled || paperSet;
  const tableDisabled = disabledAll;
  const kindName = kindMode ? (i18n.has(`layouts.kind.${kind}`) ? t(`layouts.kind.${kind}` as MessageKey) : kind) : '';
  const own = kindMode ? deviationColumns(layout, kind) : undefined;
  const edit = (change: Partial<Layout>): void => onChange({ ...working, layout: { ...layout, ...change } });
  const err = (path: string): string | undefined => {
    const problem = problemAt(problems, path);
    return problem === undefined ? undefined : problemWords(problem, i18n);
  };
  const notesAt = (prefix: string): string[] => problems.filter((problem) => problem.path.startsWith(prefix)).map((problem) => problemWords(problem, i18n));
  // Switching to a free position starts where the element is drawn now (the last preview), so nothing jumps; switching back removes `free`.
  const switchFree = (target: Target, toFree: boolean): void => onChange({ ...working, layout: toFree ? withFree(layout, target, startBox(layout, options, frames, target, pageWidthMm)) : withoutFree(layout, target) });
  const setFree = (target: Target, box: Box): void => onChange({ ...working, layout: withFree(layout, target, box) });
  const logoFree = freeBoxOf(layout, { element: 'logo' });
  const contactFree = freeBoxOf(layout, { element: 'contact' });
  const placeChoices: Choice[] = (['left', 'center', 'right'] as const).map((value) => ({ value, label: t(`layouts.place.${value}`) }));
  const sideChoices = (['left', 'right'] as const).map((value) => ({ value, label: t(`layouts.place.${value}`) }));
  const { ranges } = options;
  const font = options.fonts.find((candidate) => candidate.id === layout.type.baseFont);
  // Own fonts stand together in a group of their own, after the shipped ones (ADR-0050 slice 6).
  const fontChoices: Choice[] = options.fonts.map((candidate) =>
    candidate.kind === 'own' ? { value: candidate.id, label: candidate.label, group: t('layouts.fonts.group') } : { value: candidate.id, label: `${candidate.label} (${t(`layouts.font.kind.${candidate.kind}`)})` },
  );
  const fontHint = (id: string | undefined): string | undefined => {
    const chosen = options.fonts.find((candidate) => candidate.id === id);
    if (chosen === undefined) return undefined;
    const base = t('layouts.type.scripts', { scripts: chosen.scripts.map((script) => (i18n.has(`layouts.script.${script}`) ? t(`layouts.script.${script}` as MessageKey) : script)).join(', ') }) + (chosen.tabularFigures ? `. ${t('layouts.type.tabular')}.` : '.');
    // A style without a file is drawn with the regular file of the font; the editor says so (headings and totals are bold).
    const missing = (['bold', 'italic', 'boldItalic'] as const).filter((style) => chosen.kind === 'own' && !chosen.styles.includes(style));
    return missing.length === 0 ? base : `${base} ${t('layouts.fonts.missingStyles', { styles: missing.map((style) => t(`layouts.fonts.style.${style}`)).join(', ') })}`;
  };
  const headingFont = layout.type.headingFont ?? '';

  const [hex, setHex] = useState(layout.type.accentColor);
  useEffect(() => setHex(layout.type.accentColor), [layout.type.accentColor]);
  const hexValid = HEX.test(hex);
  const contrast = contrastOnWhite(layout.type.accentColor);

  const columns = kindMode ? (own ?? layout.table.columns) : layout.table.columns;
  const shown = new Set(columns);
  const hiddenOptional = options.optionalTableColumns.filter((column) => !shown.has(column));
  const setColumns = (next: readonly string[]): void => (kindMode ? onChange({ ...working, layout: withDeviation(layout, kind, next) }) : edit({ table: { ...layout.table, columns: next } }));
  const tableProblems = problems.filter((problem) => problem.path.startsWith(kindMode ? `deviations.${kind}.table.columns` : 'table.columns'));
  const listShown = !kindMode || own !== undefined;
  const footerProblems = problems.filter((problem) => problem.path.startsWith('footer.'));

  return (
    <div className="stack" aria-label={t('layouts.editor.panel')} role="group" data-testid="layout-panel">
      {kindMode && (
        <p className="hint" data-testid="layout-kind-note">
          {t('layouts.kind.sameElsewhere')}
        </p>
      )}
      <Group id="layout-g-page" title={t('layouts.group.page')}>
        <NumberInput label={t('layouts.page.margin')} value={layout.page.marginMm} min={ranges.marginMm.min} max={ranges.marginMm.max} disabled={disabled} error={err('page.marginMm')} onChange={(marginMm) => edit({ page: { marginMm } })} />
      </Group>

      <Group id="layout-g-type" title={t('layouts.group.type')}>
        <SelectInput label={t('layouts.type.baseFont')} value={layout.type.baseFont} choices={fontChoices} disabled={disabled} error={err('type.baseFont')} hint={font === undefined ? undefined : fontHint(font.id)} onChange={(baseFont) => edit({ type: { ...layout.type, baseFont } })} />
        <SelectInput
          label={t('layouts.type.headingFont')}
          value={headingFont}
          choices={[{ value: '', label: t('layouts.type.headingSame') }, ...fontChoices]}
          disabled={disabled}
          error={err('type.headingFont')}
          hint={headingFont === '' ? undefined : fontHint(headingFont)}
          onChange={(value) => {
            const { headingFont: _drop, ...rest } = layout.type;
            edit({ type: value === '' ? rest : { ...rest, headingFont: value } });
          }}
        />
        <NumberInput label={t('layouts.type.baseSize')} value={layout.type.baseSizePt} step={0.5} min={ranges.baseSizePt.min} max={ranges.baseSizePt.max} disabled={disabled} error={err('type.baseSizePt')} onChange={(baseSizePt) => edit({ type: { ...layout.type, baseSizePt } })} />
        <div className={styles['colour']}>
          <Field label={t('layouts.type.accent')}>
            {(aria) => <input type="color" className={styles['swatch']} {...aria} value={HEX.test(layout.type.accentColor) ? layout.type.accentColor.toLowerCase() : '#000000'} disabled={disabled} onChange={(event) => edit({ type: { ...layout.type, accentColor: event.target.value } })} />}
          </Field>
          <Field
            label={t('layouts.type.accentHex')}
            error={!hexValid ? t('layouts.problem.unknown_value', { where: t('layouts.path.type.accentColor') }) : err('type.accentColor')}
            hint={contrast === undefined ? undefined : t('layouts.type.contrast', { ratio: i18n.number(Math.round(contrast * 10) / 10, { minimumFractionDigits: 1, maximumFractionDigits: 1 }), min: i18n.number(ranges.minAccentContrast) })}
          >
            {(aria) => (
              <input
                className="input mono"
                {...aria}
                value={hex}
                maxLength={7}
                spellCheck={false}
                autoCapitalize="none"
                disabled={disabled}
                onChange={(event) => {
                  setHex(event.target.value);
                  if (HEX.test(event.target.value)) edit({ type: { ...layout.type, accentColor: event.target.value.toLowerCase() } });
                }}
                onBlur={() => setHex(layout.type.accentColor)}
              />
            )}
          </Field>
        </div>
      </Group>

      <Group id="layout-g-paper" title={t('layouts.group.paper')}>
        <p className="muted">{t('layouts.paper.lead')}</p>
        {notesAt('letterPaper').map((note, index) => (
          <div key={index} className="field-error" data-testid="layout-paper-problem">
            {note}
          </div>
        ))}
        <ImageControl
          fileId={working.letterPaperFileId}
          disabled={disabled}
          onFileId={(letterPaperFileId) => onChange({ ...working, letterPaperFileId })}
          purpose="letter_paper"
          testId="layout-paper"
          labels={{ title: t('layouts.paper.first'), none: t('layouts.paper.none'), alt: t('layouts.paper.alt'), upload: t('layouts.paper.upload'), remove: t('layouts.paper.remove'), uploading: t('layouts.paper.uploading') }}
        />
        {paperSet && (
          <>
            <SelectInput
              label={t('layouts.paper.following')}
              value={paper.followingPages}
              choices={(['same', 'own', 'none'] as const).map((value) => ({ value, label: t(`layouts.paper.following.${value}`) }))}
              disabled={disabled}
              error={err('letterPaper.followingPages')}
              onChange={(value) => onChange({ ...working, layout: withPaperSettings(layout, { followingPages: value as FollowingPages }) })}
            />
            {paper.followingPages === 'own' && (
              <ImageControl
                fileId={working.letterPaperFollowingFileId}
                disabled={disabled}
                onFileId={(letterPaperFollowingFileId) => onChange({ ...working, letterPaperFollowingFileId })}
                purpose="letter_paper"
                testId="layout-paper-following"
                labels={{ title: t('layouts.paper.followingImage'), none: t('layouts.paper.followingNone'), alt: t('layouts.paper.followingAlt'), upload: t('layouts.paper.followingUpload'), remove: t('layouts.paper.followingRemove'), uploading: t('layouts.paper.uploading') }}
              />
            )}
            <CheckInput label={t('layouts.paper.statesSeller')} checked={paper.statesSeller} disabled={disabled} onChange={(statesSeller) => onChange({ ...working, layout: withPaperSettings(layout, { statesSeller }) })} />
          </>
        )}
      </Group>

      <Group id="layout-g-letterhead" title={t('layouts.group.letterhead')}>
        {paperSet && (
          <p className="hint" data-testid="layout-paper-replaces-head">
            {t('layouts.paper.replaces')}
          </p>
        )}
        <ImageControl
          fileId={working.logoFileId}
          disabled={headDisabled}
          onFileId={(logoFileId) => onChange({ ...working, logoFileId })}
          purpose="logo"
          testId="layout-logo"
          labels={{ title: t('layouts.letterhead.logo'), none: t('layouts.letterhead.logoNone'), alt: t('layouts.letterhead.logoAlt'), upload: t('layouts.letterhead.upload'), remove: t('layouts.letterhead.remove'), uploading: t('layouts.letterhead.uploading') }}
        />
        <PositionControl name={t('layouts.frames.name.logo')} free={logoFree} sized={false} disabled={headDisabled} ranges={ranges} pageWidthMm={pageWidthMm} notes={notesAt('letterhead.logo.free')} onSwitch={(toFree) => switchFree({ element: 'logo' }, toFree)} onChange={(box) => setFree({ element: 'logo' }, box)} />
        <SelectInput label={t('layouts.letterhead.logoPlace')} value={layout.letterhead.logo.place} choices={placeChoices} disabled={headDisabled || logoFree !== undefined} error={err('letterhead.logo.place')} onChange={(place) => edit({ letterhead: { ...layout.letterhead, logo: { ...layout.letterhead.logo, place: place as Place } } })} />
        <div className={styles['pair']}>
          <NumberInput label={t('layouts.letterhead.logoWidth')} value={layout.letterhead.logo.widthMm} min={ranges.logoWidthMm.min} max={ranges.logoWidthMm.max} disabled={headDisabled} error={err('letterhead.logo.widthMm')} onChange={(widthMm) => edit({ letterhead: { ...layout.letterhead, logo: { ...layout.letterhead.logo, widthMm } } })} />
          <NumberInput label={t('layouts.letterhead.logoHeight')} value={layout.letterhead.logo.heightMm} min={ranges.logoHeightMm.min} max={ranges.logoHeightMm.max} disabled={headDisabled} error={err('letterhead.logo.heightMm')} onChange={(heightMm) => edit({ letterhead: { ...layout.letterhead, logo: { ...layout.letterhead.logo, heightMm } } })} />
        </div>
        <CheckInput label={t('layouts.letterhead.contactVisible')} checked={layout.letterhead.contact.visible} disabled={headDisabled} onChange={(visible) => edit({ letterhead: { ...layout.letterhead, contact: { ...layout.letterhead.contact, visible } } })} />
        <PositionControl name={t('layouts.frames.name.contact')} free={contactFree} sized disabled={headDisabled} locked={!layout.letterhead.contact.visible} ranges={ranges} pageWidthMm={pageWidthMm} notes={notesAt('letterhead.contact.free')} onSwitch={(toFree) => switchFree({ element: 'contact' }, toFree)} onChange={(box) => setFree({ element: 'contact' }, box)} />
        <SelectInput label={t('layouts.letterhead.contactPlace')} value={layout.letterhead.contact.place} choices={placeChoices} disabled={headDisabled || !layout.letterhead.contact.visible || contactFree !== undefined} error={err('letterhead.contact.place')} onChange={(place) => edit({ letterhead: { ...layout.letterhead, contact: { ...layout.letterhead.contact, place: place as Place } } })} />
      </Group>

      <Group id="layout-g-address" title={t('layouts.group.address')}>
        <SelectInput
          label={t('layouts.address.form')}
          value={layout.addressField.form}
          choices={[
            { value: 'A', label: t('layouts.address.formA') },
            { value: 'B', label: t('layouts.address.formB') },
          ]}
          disabled={disabled}
          error={err('addressField.form')}
          onChange={(form) => edit({ addressField: { ...layout.addressField, form: form === 'A' ? 'A' : 'B' } })}
        />
        <SelectInput label={t('layouts.address.window')} value={layout.addressField.window} choices={sideChoices} disabled={disabled} error={err('addressField.window')} onChange={(window) => edit({ addressField: { ...layout.addressField, window: window as Side } })} />
        <CheckInput label={t('layouts.address.returnLine')} checked={layout.addressField.returnAddressLine} disabled={disabled} onChange={(returnAddressLine) => edit({ addressField: { ...layout.addressField, returnAddressLine } })} />
        <CheckInput label={t('layouts.address.foldMarks')} checked={layout.addressField.foldMarks} disabled={disabled} onChange={(foldMarks) => edit({ addressField: { ...layout.addressField, foldMarks } })} />
      </Group>

      <Group id="layout-g-table" title={t('layouts.group.table')}>
        {kindMode ? (
          <>
            <p className="muted">{t('layouts.kind.tableLead', { kind: kindName })}</p>
            <CheckInput label={t('layouts.kind.own', { kind: kindName })} checked={own !== undefined} disabled={tableDisabled} onChange={(on) => onChange({ ...working, layout: withDeviation(layout, kind, on ? [...layout.table.columns] : undefined) })} />
            <p className="hint">{t('layouts.kind.ownHint')}</p>
          </>
        ) : (
          <p className="muted">{t('layouts.table.lead')}</p>
        )}
        {tableProblems.map((problem, index) => (
          <div key={index} className="field-error">
            {problemWords(problem, i18n)}
          </div>
        ))}
        {listShown && (
        <ol className={styles['columns']} aria-label={t('layouts.table.columns')} data-testid="table-columns">
          {columns.map((column, index) => {
            const optional = options.optionalTableColumns.includes(column);
            const name = columnName(column, i18n);
            return (
              <li key={column} className={styles['columnRow']} data-column={column}>
                <span className={styles['columnName']}>{name}</span>
                {!optional && <span className="muted">{t('layouts.table.locked')}</span>}
                {optional && !tableDisabled && <CheckInput label={t('layouts.table.show', { name })} checked onChange={() => setColumns(columns.filter((entry) => entry !== column))} />}
                {!tableDisabled && (
                  <span className={styles['footerMoves']}>
                    <SignButton sign="↑" label={t('layouts.table.up', { name })} disabled={index === 0} onClick={() => setColumns(moved(columns, index, -1))} />
                    <SignButton sign="↓" label={t('layouts.table.down', { name })} disabled={index === columns.length - 1} onClick={() => setColumns(moved(columns, index, 1))} />
                  </span>
                )}
              </li>
            );
          })}
          {hiddenOptional.map((column) => {
            const name = columnName(column, i18n);
            return (
              <li key={column} className={styles['columnRow']} data-column={column} data-hidden="true">
                <span className={`${styles['columnName']} muted`}>
                  {name} ({t('layouts.table.hidden')})
                </span>
                <CheckInput
                  label={t('layouts.table.show', { name })}
                  checked={false}
                  disabled={tableDisabled}
                  onChange={() => {
                    const at = columns.lastIndexOf('amount');
                    setColumns(at < 0 ? [...columns, column] : [...columns.slice(0, at), column, ...columns.slice(at)]);
                  }}
                />
              </li>
            );
          })}
        </ol>
        )}
      </Group>

      <Group id="layout-g-payment" title={t('layouts.group.payment')}>
        <SelectInput label={t('layouts.payment.place')} value={layout.payment.scanToPayPlace} choices={sideChoices} disabled={disabled} error={err('payment.scanToPayPlace')} hint={t('layouts.payment.hint')} onChange={(scanToPayPlace) => edit({ payment: { scanToPayPlace: scanToPayPlace as Side } })} />
      </Group>

      <Group id="layout-g-footer" title={t('layouts.group.footer')}>
        {paperSet && (
          <p className="hint" data-testid="layout-paper-replaces-footer">
            {t('layouts.paper.replaces')}
          </p>
        )}
        {footerProblems.map((problem, index) => (
          <div key={index} className="field-error">
            {problemWords(problem, i18n)}
          </div>
        ))}
        <FooterEditor
          footer={layout.footer}
          options={options}
          disabled={headDisabled}
          pageWidthMm={pageWidthMm}
          freeOf={(index) => freeBoxOf(layout, { element: 'footerColumn', index })}
          notesOf={(index) => notesAt(`footer.columnFrames.${index}`)}
          onSwitchFree={(index, toFree) => switchFree({ element: 'footerColumn', index }, toFree)}
          onFree={(index, box) => setFree({ element: 'footerColumn', index }, box)}
          onChange={(footer) => edit({ footer })}
        />
      </Group>

      <Group id="layout-g-following" title={t('layouts.group.following')}>
        <CheckInput label={t('layouts.following.logo')} checked={layout.followingPages.logo} disabled={headDisabled} onChange={(logo) => edit({ followingPages: { logo } })} />
      </Group>
    </div>
  );
}

/**
 * An image of the layout: its logo or its letter paper. Shown, uploaded (stored as a file first, as on "Meine Firma"), removed. An image is part of the
 * working copy until "Übernehmen".
 */
function ImageControl({ fileId, disabled, onFileId, purpose, testId, labels }: { fileId: string | null; disabled: boolean; onFileId: (fileId: string | null) => void; purpose: 'logo' | 'letter_paper'; testId: string; labels: { title: string; none: string; alt: string; upload: string; remove: string; uploading: string } }) {
  const inputId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  // A file that was just uploaded is not named by any saved version yet, so the server would not show it: show the chosen file itself.
  const [local, setLocal] = useState<{ fileId: string; url: string } | undefined>(undefined);
  useEffect(() => () => (local === undefined ? undefined : URL.revokeObjectURL(local.url)), [local]);
  const source = fileId === null ? undefined : local?.fileId === fileId ? local.url : `/api/organization/logo/${encodeURIComponent(fileId)}`;
  return (
    <div className="stack-sm">
      <span className={styles['label']}>{labels.title}</span>
      {error !== undefined && <ErrorNotice error={error} />}
      {source === undefined ? (
        <p data-testid={`${testId}-none`} className="muted">
          {labels.none}
        </p>
      ) : (
        <img src={source} alt={labels.alt} data-testid={testId} className={purpose === 'letter_paper' ? styles['paperThumb'] : styles['logo']} />
      )}
      {!disabled && (
        <div className="cluster">
          <label htmlFor={inputId}>{labels.upload}</label>
          <input
            id={inputId}
            type="file"
            accept="image/png,image/jpeg"
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file === undefined) return;
              setBusy(true);
              setError(undefined);
              uploadLogo(file, purpose).then(
                (id) => {
                  setBusy(false);
                  setLocal({ fileId: id, url: URL.createObjectURL(file) });
                  onFileId(id);
                },
                (failure: unknown) => {
                  setBusy(false);
                  setError(failure);
                },
              );
            }}
          />
          {fileId !== null && (
            <button type="button" className="btn" disabled={busy} onClick={() => onFileId(null)}>
              {labels.remove}
            </button>
          )}
          {busy && (
            <span role="status" className="muted">
              {labels.uploading}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
