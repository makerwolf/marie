import type { RichText } from '@marie/richtext/plain';
import { RichTextView } from '../../ui/richtext/RichTextView';

/** What a line says on a page that only shows it: the name, and below it the formatted description (built from the structure with React elements, never as HTML). */
export function LineText({ name, description }: { name: string; description: RichText | null }) {
  return (
    <>
      <span>{name}</span>
      {description !== null && (
        <div className="muted">
          <RichTextView text={description} />
        </div>
      )}
    </>
  );
}
