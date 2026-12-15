import { Fragment, type ReactNode } from 'react';
import { normalizeRichText, type Run, type RichText } from '@marie/richtext/plain';
import styles from './RichText.module.css';

/** The runs of a paragraph or list entry as React elements (never as HTML): marks become elements, a size a data attribute, a colour a style property. */
function runsView(runs: readonly Run[]): ReactNode[] {
  return runs.map((run, index) => {
    let node: ReactNode = run.text.split('\n').flatMap((part, at) => (at === 0 ? [part] : [<br key={`br-${at}`} />, part]));
    if (run.bold === true) node = <strong>{node}</strong>;
    if (run.italic === true) node = <em>{node}</em>;
    if (run.underline === true) node = <u>{node}</u>;
    if (run.size !== undefined || run.color !== undefined) node = <span data-size={run.size} style={run.color === undefined ? undefined : { color: run.color }}>{node}</span>;
    return <Fragment key={index}>{node}</Fragment>;
  });
}

/**
 * A formatted description as the pages show it: paragraphs and lists, bold, italic, underline, size and colour. Built from the structure with React elements; the
 * text is never HTML.
 */
export function RichTextView({ text }: { text: RichText | null | undefined }) {
  if (text === null || text === undefined) return null;
  const blocks = normalizeRichText(text).blocks;
  if (blocks.length === 0) return null;
  return (
    <div className={`${styles['rich']} ${styles['view']}`}>
      {blocks.map((block, index) => {
        if (block.type === 'paragraph') return <p key={index}>{runsView(block.runs)}</p>;
        const items = block.items.map((item, at) => <li key={at}>{runsView(item.runs)}</li>);
        return block.type === 'bulletList' ? <ul key={index}>{items}</ul> : <ol key={index}>{items}</ol>;
      })}
    </div>
  );
}
