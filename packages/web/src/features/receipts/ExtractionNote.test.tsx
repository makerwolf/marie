import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderIn } from '../../test/render';
import { ExtractionNote } from './ExtractionNote';

const run = { method: 'structured' as const, syntax: 'cii' as const, specification: 'urn:cen.eu:en16931:2017', container: 'xml' as const, problems: [], createdAt: '2026-12-02T10:00:00Z' };

describe('ExtractionNote', () => {
  it('names the format and the source, and has no problem list when there is none', () => {
    renderIn(<ExtractionNote extraction={run} />);
    expect(screen.getByText('Aus der E-Rechnung gelesen')).toBeInTheDocument();
    expect(screen.getByTestId('extraction-from')).toHaveTextContent('CII / ZUGFeRD · Factur-X');
    expect(screen.queryByTestId('extraction-problems')).not.toBeInTheDocument();
  });

  it('says that the invoice was attached to a PDF, and the ebInterface version', () => {
    renderIn(<ExtractionNote extraction={{ ...run, syntax: 'ebinterface', specification: '6p1', container: 'pdf' }} />);
    expect(screen.getByTestId('extraction-from')).toHaveTextContent('ebInterface 6.1');
    expect(screen.getByTestId('extraction-from')).toHaveTextContent('PDF-Datei');
  });

  it('puts the problems in German for known codes and shows the message of an unknown one', () => {
    renderIn(
      <ExtractionNote
        extraction={{
          ...run,
          problems: [
            { code: 'breakdown_differs_from_totals', message: 'raw one' },
            { code: 'lines_not_taken', message: 'raw two' },
            { code: 'something_new', message: 'The reader says this.' },
          ],
        }}
      />,
    );
    const list = within(screen.getByTestId('extraction-problems'));
    expect(list.getByText('Die Summe der Steuerzeilen stimmt nicht mit den Gesamtbeträgen überein.')).toBeInTheDocument();
    expect(list.getByText(/Die Zeilen wurden nicht übernommen/u)).toBeInTheDocument();
    expect(list.getByText('The reader says this.')).toBeInTheDocument();
    expect(list.queryByText('raw one')).not.toBeInTheDocument();
  });

  it('speaks English', () => {
    renderIn(<ExtractionNote extraction={{ ...run, syntax: 'ubl', problems: [{ code: 'gross_differs', message: 'x' }] }} />, { locale: 'en' });
    expect(screen.getByText('Read from the e-invoice')).toBeInTheDocument();
    expect(screen.getByTestId('extraction-from')).toHaveTextContent('UBL');
    expect(screen.getByText('Net plus tax does not equal the gross amount of the file.')).toBeInTheDocument();
  });

  it('shows nothing without a run', () => {
    renderIn(<ExtractionNote extraction={null} />);
    expect(screen.queryByText('Aus der E-Rechnung gelesen')).not.toBeInTheDocument();
  });
});
