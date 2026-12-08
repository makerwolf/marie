import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderIn } from '../../test/render';
import { ImportedNote } from './ImportedNote';

const SHA = 'a'.repeat(64);
const file = { id: '00000000-0000-7000-8000-0000000000f1', sha256: SHA } as never;

describe('ImportedNote', () => {
  it('says where an imported receipt comes from and shows the checksum of the original file', () => {
    renderIn(<ImportedNote receipt={{ origin: 'import', importedFrom: { sourceSystem: 'sevdesk' }, files: [file] }} />);
    expect(screen.getByTestId('imported-from')).toHaveTextContent('Dieser Beleg wurde aus sevdesk importiert.');
    expect(screen.getByTestId('imported-checksum')).toHaveTextContent(`Prüfsumme der Originaldatei (SHA-256): ${SHA}`);
  });

  it('names the previous system in general when the source is not known', () => {
    renderIn(<ImportedNote receipt={{ origin: 'import', importedFrom: null, files: [] }} />);
    expect(screen.getByTestId('imported-from')).toHaveTextContent('Dieser Beleg wurde aus dem bisherigen System importiert.');
    expect(screen.queryByTestId('imported-checksum')).not.toBeInTheDocument();
  });

  it('shows nothing for a receipt that was captured here', () => {
    renderIn(<ImportedNote receipt={{ origin: 'capture', importedFrom: null, files: [file] }} />);
    expect(screen.queryByTestId('imported-from')).not.toBeInTheDocument();
  });
});
