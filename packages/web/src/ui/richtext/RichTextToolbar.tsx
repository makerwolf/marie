import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { useEditorState } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import { useI18n } from '../../i18n';
import { contrastOnWhite } from '../../features/layouts/model';
import type { TextSize } from './extensions';
import styles from './RichText.module.css';

/** The recommended contrast of text against white paper (WCAG 2, level AA): a colour below it is warned about, not refused. */
export const MIN_TEXT_CONTRAST = 4.5;

export interface ColorChoice {
  readonly hex: string;
  readonly label: string;
}

/** A fixed small palette; every colour has a contrast of at least 4.5 against white. */
const PALETTE: readonly { readonly hex: string; readonly key: 'gray' | 'red' | 'orange' | 'green' | 'blue' | 'violet' }[] = [
  { hex: '#4b5563', key: 'gray' },
  { hex: '#b91c1c', key: 'red' },
  { hex: '#b45309', key: 'orange' },
  { hex: '#15803d', key: 'green' },
  { hex: '#1d4ed8', key: 'blue' },
  { hex: '#6d28d9', key: 'violet' },
];

interface ToolProps {
  readonly id: string;
  readonly index: number;
  readonly current: number;
  readonly setCurrent: (index: number) => void;
  readonly disabled: boolean;
  readonly label: string;
  readonly pressed?: boolean;
  readonly onPress: () => void;
  readonly children: ReactNode;
  readonly expanded?: boolean;
  readonly controls?: string;
  readonly buttonRef?: RefObject<HTMLButtonElement | null>;
}

function Tool({ id, index, current, setCurrent, disabled, label, pressed, onPress, children, expanded, controls, buttonRef }: ToolProps) {
  return (
    <button
      ref={buttonRef}
      type="button"
      className={`btn btn-sm btn-quiet ${styles['tool']}`}
      data-tool={id}
      aria-label={label}
      title={label}
      {...(pressed !== undefined && { 'aria-pressed': pressed })}
      {...(expanded !== undefined && { 'aria-expanded': expanded, 'aria-controls': controls })}
      tabIndex={index === current ? 0 : -1}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onFocus={() => setCurrent(index)}
      onClick={onPress}
    >
      {children}
    </button>
  );
}

/**
 * The controls of the text field: toggle buttons with `aria-pressed`, three sizes, a colour panel. One toolbar in the ARIA sense: one tab stop, the arrow keys, Home
 * and End move between the buttons. A mouse press keeps the selection in the text. Tab leaves it for the text (nothing traps the focus).
 */
export function RichTextToolbar({ editor, disabled, layoutColors }: { editor: Editor; disabled: boolean; layoutColors: readonly ColorChoice[] }) {
  const { t, number } = useI18n();
  const toolbar = useRef<HTMLDivElement>(null);
  const colorButton = useRef<HTMLButtonElement>(null);
  const [current, setCurrent] = useState(0);
  const [panelOpen, setPanelOpen] = useState(false);
  const panelId = useId();
  const state = useEditorState({
    editor,
    selector: ({ editor: ed }) => {
      const sizeMark = ed.getAttributes('size')['size'];
      const color = ed.getAttributes('color')['color'];
      return {
        bold: ed.isActive('bold'),
        italic: ed.isActive('italic'),
        underline: ed.isActive('underline'),
        bulletList: ed.isActive('bulletList'),
        numberedList: ed.isActive('orderedList'),
        size: (sizeMark === 'small' || sizeMark === 'large' ? sizeMark : 'normal') as TextSize,
        color: typeof color === 'string' ? color : null,
      };
    },
  });

  const tools = (): HTMLButtonElement[] => Array.from(toolbar.current?.querySelectorAll<HTMLButtonElement>('button[data-tool]') ?? []);
  const onKeyDown = (event: KeyboardEvent): void => {
    const buttons = tools();
    const at = buttons.findIndex((button) => button === document.activeElement);
    if (at < 0) return;
    const next = event.key === 'ArrowRight' ? (at + 1) % buttons.length : event.key === 'ArrowLeft' ? (at + buttons.length - 1) % buttons.length : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault();
    setCurrent(next);
    buttons[next]?.focus();
  };

  const run = (command: (chain: ReturnType<Editor['chain']>) => ReturnType<Editor['chain']>): void => {
    command(editor.chain().focus()).run();
  };
  const choices: readonly ColorChoice[] = [...layoutColors, ...PALETTE.filter((entry) => !layoutColors.some((choice) => choice.hex === entry.hex)).map((entry) => ({ hex: entry.hex, label: t(`richtext.color.${entry.key}`) }))];
  const contrast = state.color === null ? undefined : contrastOnWhite(state.color);
  const warn = contrast !== undefined && contrast < MIN_TEXT_CONTRAST;
  const [customValue, setCustomValue] = useState('#1d4ed8');
  useEffect(() => {
    if (state.color !== null) setCustomValue(state.color);
  }, [state.color]);

  return (
    <>
      <div ref={toolbar} className={styles['toolbar']} role="toolbar" aria-label={t('richtext.toolbar')} onKeyDown={onKeyDown}>
        <div className={styles['group']} role="group">
          <Tool id="bold" index={0} current={current} setCurrent={setCurrent} disabled={disabled} label={t('richtext.bold')} pressed={state.bold} onPress={() => run((chain) => chain.toggleBold())}>
            <strong aria-hidden="true">B</strong>
          </Tool>
          <Tool id="italic" index={1} current={current} setCurrent={setCurrent} disabled={disabled} label={t('richtext.italic')} pressed={state.italic} onPress={() => run((chain) => chain.toggleItalic())}>
            <em aria-hidden="true">I</em>
          </Tool>
          <Tool id="underline" index={2} current={current} setCurrent={setCurrent} disabled={disabled} label={t('richtext.underline')} pressed={state.underline} onPress={() => run((chain) => chain.toggleUnderline())}>
            <u aria-hidden="true">U</u>
          </Tool>
        </div>
        <div className={styles['group']} role="group">
          <Tool id="bullet" index={3} current={current} setCurrent={setCurrent} disabled={disabled} label={t('richtext.bulletList')} pressed={state.bulletList} onPress={() => run((chain) => chain.toggleBulletList())}>
            <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
              <path d="M9 6h11 M9 12h11 M9 18h11 M4 6h.01 M4 12h.01 M4 18h.01" />
            </svg>
          </Tool>
          <Tool id="numbered" index={4} current={current} setCurrent={setCurrent} disabled={disabled} label={t('richtext.numberedList')} pressed={state.numberedList} onPress={() => run((chain) => chain.toggleOrderedList())}>
            <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
              <path d="M10 6h10 M10 12h10 M10 18h10 M4 5l1.5-1v5 M3.5 14h2.5l-2.5 3.5h3" />
            </svg>
          </Tool>
        </div>
        <div className={styles['group']} role="group">
          <Tool id="small" index={5} current={current} setCurrent={setCurrent} disabled={disabled} label={t('richtext.size.small')} pressed={state.size === 'small'} onPress={() => run((chain) => chain.setTextSize('small'))}>
            <span aria-hidden="true" className={styles['sizeSmall']}>A</span>
          </Tool>
          <Tool id="normal" index={6} current={current} setCurrent={setCurrent} disabled={disabled} label={t('richtext.size.normal')} pressed={state.size === 'normal'} onPress={() => run((chain) => chain.setTextSize('normal'))}>
            <span aria-hidden="true">A</span>
          </Tool>
          <Tool id="large" index={7} current={current} setCurrent={setCurrent} disabled={disabled} label={t('richtext.size.large')} pressed={state.size === 'large'} onPress={() => run((chain) => chain.setTextSize('large'))}>
            <span aria-hidden="true" className={styles['sizeLarge']}>A</span>
          </Tool>
        </div>
        <div className={styles['group']} role="group">
          <Tool id="color" index={8} current={current} setCurrent={setCurrent} disabled={disabled} buttonRef={colorButton} label={t('richtext.color')} expanded={panelOpen} controls={panelId} onPress={() => setPanelOpen((open) => !open)}>
            <span className={styles['colorMark']} aria-hidden="true" style={state.color === null ? undefined : { background: state.color }} />
          </Tool>
        </div>
      </div>
      {panelOpen && (
        <div
          id={panelId}
          className={styles['panel']}
          role="group"
          aria-label={t('richtext.color.panel')}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              setPanelOpen(false);
              colorButton.current?.focus();
            }
          }}
        >
          <button type="button" className={`btn btn-sm ${styles['tool']}`} aria-pressed={state.color === null} disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={() => run((chain) => chain.setTextColor(null))}>
            {t('richtext.color.default')}
          </button>
          {choices.map((choice) => (
            <button
              key={choice.hex}
              type="button"
              className={styles['swatch']}
              aria-label={choice.label}
              title={choice.label}
              aria-pressed={state.color === choice.hex}
              disabled={disabled}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => run((chain) => chain.setTextColor(choice.hex))}
            >
              <span className={styles['swatchColor']} style={{ background: choice.hex }} />
            </button>
          ))}
          <label className={styles['customColor']}>
            <span>{t('richtext.color.custom')}</span>
            <input type="color" value={customValue} disabled={disabled} onChange={(event) => { setCustomValue(event.target.value); run((chain) => chain.setTextColor(event.target.value)); }} />
          </label>
          <p className={styles['warning']} role="status">
            {warn ? t('richtext.color.lowContrast', { ratio: number(Math.round(contrast * 10) / 10, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) }) : ''}
          </p>
        </div>
      )}
    </>
  );
}
