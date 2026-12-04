import { screen } from '@testing-library/react';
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
