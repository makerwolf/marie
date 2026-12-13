import type { RichText } from '@marie/richtext/plain';
import { plainOf } from '../../lib/descriptionText';

/** What a line says on a page that only shows it: the name, and below it the plain text of the description (ADR-0054; the formatting is shown in the PDF). */
export function LineText({ name, description }: { name: string; description: RichText | null }) {
  const text = plainOf(description);
  return (
    <>
      <span>{name}</span>
      {text !== '' && (
        <span className="muted" style={{ display: 'block', whiteSpace: 'pre-line', fontWeight: 'normal' }}>
          {text}
        </span>
      )}
    </>
  );
}
