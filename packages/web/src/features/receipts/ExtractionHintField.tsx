import { TextField } from '../../ui/Field';

/** The hint of the person for the Belegerkennung (what kind of document this is): one short line, at most 200 characters; it helps the model choose the category and is never booked. */
export function ExtractionHintField({
  value,
  onChange,
  label,
  help,
  testId,
  readOnly = false,
  autoFocus = false,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  help: string;
  testId?: string;
  readOnly?: boolean;
  autoFocus?: boolean;
}) {
  return (
    <div style={{ maxWidth: '52rem' }}>
      <TextField label={label} hint={help} value={value} onChange={(event) => onChange(event.target.value)} maxLength={200} autoComplete="off" readOnly={readOnly} autoFocus={autoFocus} name="extractionHint" data-testid={testId} />
    </div>
  );
}
