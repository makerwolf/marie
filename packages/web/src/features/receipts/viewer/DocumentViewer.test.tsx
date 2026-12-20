import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderIn } from '../../../test/render';
import { DocumentViewer } from './DocumentViewer';

vi.mock('./pdf', () => ({
  openPdf: vi.fn(),
}));

import { openPdf } from './pdf';

afterEach(() => {
  vi.clearAllMocks();
});

describe('DocumentViewer PDF error handling', () => {
  it('catches a rejected getPage(1) after openPdf resolves and renders an error alert', async () => {
    const destroy = vi.fn().mockResolvedValue(undefined);
    vi.mocked(openPdf).mockResolvedValue({
      doc: {
        numPages: 1,
        getPage: vi.fn().mockRejectedValue(new Error('corrupt page stream')),
      },
      destroy,
    } as never);

    renderIn(<DocumentViewer fileId="f-1" mimeType="application/pdf" fileName="broken.pdf" bytes={new ArrayBuffer(8)} />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Etwas ist schiefgegangen.');
  });
});

describe('DocumentViewer as one file of several', () => {
  const twoPages = () => {
    const page = { rotate: 0, getViewport: () => ({ width: 100, height: 140 }), render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }) };
    vi.mocked(openPdf).mockResolvedValue({ doc: { numPages: 2, getPage: vi.fn().mockResolvedValue(page) }, destroy: vi.fn().mockResolvedValue(undefined) } as never);
  };

  it('goes on with the next file after the last page, and back to the previous one before the first', async () => {
    twoPages();
    const next = vi.fn();
    const previous = vi.fn();
    renderIn(<DocumentViewer fileId="f-1" mimeType="application/pdf" fileName="a.pdf" bytes={new ArrayBuffer(8)} neighbours={{ next, previous }} />);
    await screen.findByText('Seite 1 von 2');
    fireEvent.keyDown(document, { key: 'PageUp' });
    expect(previous).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document, { key: 'PageDown' });
    expect(next).not.toHaveBeenCalled();
    await screen.findByText('Seite 2 von 2');
    fireEvent.keyDown(document, { key: 'PageDown' });
    expect(next).toHaveBeenCalledTimes(1);
    // The button at the end of the file does the same.
    expect(screen.getByRole('button', { name: 'Nächste Seite' })).toBeEnabled();
  });

  it('stops at the ends without neighbours, as before', async () => {
    twoPages();
    renderIn(<DocumentViewer fileId="f-1" mimeType="application/pdf" fileName="a.pdf" bytes={new ArrayBuffer(8)} />);
    await screen.findByText('Seite 1 von 2');
    expect(screen.getByRole('button', { name: 'Vorherige Seite' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'PageDown' });
    await screen.findByText('Seite 2 von 2');
    expect(screen.getByRole('button', { name: 'Nächste Seite' })).toBeDisabled();
  });

  it('opens the last page of the previous file when asked to land there', async () => {
    twoPages();
    renderIn(<DocumentViewer fileId="f-1" mimeType="application/pdf" fileName="a.pdf" bytes={new ArrayBuffer(8)} neighbours={{ landOn: 'last' }} />);
    await screen.findByText('Seite 2 von 2');
  });
});
