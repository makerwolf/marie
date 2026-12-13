import { useEffect, useRef } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import type { RichText } from '@marie/richtext/plain';
import { sameRichText, type Description } from '../../lib/descriptionText';
import { docOfRichText, richTextOfDoc } from './convert';
import { editorExtensions } from './extensions';
import { RichTextToolbar, type ColorChoice } from './RichTextToolbar';
import styles from './RichText.module.css';

export interface RichTextEditorProps {
  readonly value: RichText | null;
  readonly onChange: (value: Description | null) => void;
  readonly id: string;
  readonly labelledBy: string;
  readonly describedBy: string | undefined;
  readonly invalid: boolean;
  readonly disabled: boolean;
  readonly placeholder: string;
  readonly layoutColors: readonly ColorChoice[];
}

/**
 * The editor itself (Tiptap on ProseMirror), loaded on demand by `RichTextField`. The value is MARIE's structure: it is read once, again only when the value is
 * changed from outside (an item is chosen), and `onChange` is called only for what the person typed or pasted, so an untouched description is never rewritten.
 */
export default function RichTextEditor({ value, onChange, id, labelledBy, describedBy, invalid, disabled, placeholder, layoutColors }: RichTextEditorProps) {
  const last = useRef<RichText | null>(value);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const attributes = (): Record<string, string> => ({
    id,
    role: 'textbox',
    'aria-multiline': 'true',
    'aria-labelledby': labelledBy,
    ...(describedBy !== undefined && { 'aria-describedby': describedBy }),
    ...(invalid && { 'aria-invalid': 'true' }),
    ...(disabled && { 'aria-readonly': 'true' }),
  });

  const editor = useEditor({
    extensions: editorExtensions(placeholder) as never,
    content: docOfRichText(value),
    editable: !disabled,
    injectCSS: false,
    editorProps: { attributes: attributes() },
    onUpdate: ({ editor: ed }) => {
      const next = richTextOfDoc(ed.getJSON());
      // Typing and taking it back again leaves the stored text as it was.
      if (sameRichText(next, last.current)) return;
      last.current = next;
      onChangeRef.current(next as Description | null);
    },
  });

  useEffect(() => {
    if (!editor.isDestroyed) editor.setOptions({ editorProps: { attributes: attributes() } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, id, labelledBy, describedBy, invalid, disabled]);
  useEffect(() => {
    if (!editor.isDestroyed) editor.setEditable(!disabled);
  }, [editor, disabled]);
  // A value changed from outside (a chosen item) replaces the text; the value the editor reported itself does not.
  useEffect(() => {
    if (editor.isDestroyed || sameRichText(value, last.current)) return;
    last.current = value;
    editor.commands.setContent(docOfRichText(value), { emitUpdate: false });
  }, [editor, value]);

  return (
    <>
      <RichTextToolbar editor={editor} disabled={disabled} layoutColors={layoutColors} />
      <EditorContent editor={editor} className={`${styles['content']} ${styles['rich']}`} />
    </>
  );
}
