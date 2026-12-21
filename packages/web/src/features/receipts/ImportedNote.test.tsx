import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderIn } from '../../test/render';
import { ImportedNote } from './ImportedNote';

const SHA = 'a'.repeat(64);
const file = { id: '00000000-0000-7000-8000-0000000000f1', sha256: SHA } as never;

describe('ImportedNote', () => {
  it('says where an imported receipt comes from and hides the checksum of the original file until the tag is pressed', async () => {
    renderIn(<ImportedNote receipt={{ origin: 'import', importedFrom: { sourceSystem: 'sevdesk', sourceKind: 'voucher' }, files: [file] }} />);
    expect(screen.getByTestId('imported-from')).toHaveTextContent('Aus sevdesk importiert');
    expect(screen.queryByTestId('imported-checksum')).not.toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: 'Aus sevdesk importiert' });
    expect(toggle).toHaveAttribute('title', 'Prüfsumme der Originaldatei anzeigen');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await userEvent.setup().click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('imported-checksum')).toHaveTextContent(`Prüfsumme der Originaldatei (SHA-256): ${SHA}`);
    expect(screen.queryByTestId('imported-from-invoice')).not.toBeInTheDocument();
  });

  it('says that a receipt made of an issued invoice of the old system is no invoice of MARIE', () => {
    renderIn(<ImportedNote receipt={{ origin: 'import', importedFrom: { sourceSystem: 'sevdesk', sourceKind: 'invoice_receipt' }, files: [file] }} />);
    expect(screen.getByTestId('imported-from-invoice')).toHaveTextContent('Rechnung aus dem alten System (nicht von MARIE ausgestellt)');
  });

  it('names the previous system in general when the source is not known', () => {
    renderIn(<ImportedNote receipt={{ origin: 'import', importedFrom: null, files: [] }} />);
    expect(screen.getByTestId('imported-from')).toHaveTextContent('Aus dem bisherigen System importiert');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows nothing for a receipt that was captured here', () => {
    renderIn(<ImportedNote receipt={{ origin: 'capture', importedFrom: null, files: [file] }} />);
    expect(screen.queryByTestId('imported-from')).not.toBeInTheDocument();
  });
});
