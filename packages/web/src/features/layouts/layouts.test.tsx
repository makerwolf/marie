import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, sessionView, signedInRoutes, type Call, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

// The viewer draws PDFs with pdf.js, which jsdom cannot do: the test only needs to know what it was given.
vi.mock('../receipts/viewer/DocumentViewer', () => ({
  DocumentViewer: ({ bytes, drawn, overlay }: { bytes?: ArrayBuffer; drawn?: { drawing: { pages: unknown[] } }; overlay?: (page: { page: number; width: number; height: number }) => ReactNode }) => (
    <div data-testid="viewer-stub">
      {drawn !== undefined ? `drawn:${drawn.drawing.pages.length}` : `bytes:${bytes?.byteLength ?? -1}`}
      {overlay?.({ page: 1, width: 420, height: 594 })}
    </div>
  ),
}));

// Most tests look at the real PDF; the fast preview has its own describe at the end.
beforeEach(() => {
  globalThis.localStorage.setItem('marie.layouts.pdfPreview', 'on');
});

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

const COMMANDS = 'POST /api/commands/';
const BASE_LAYOUT = {
  schemaVersion: 1,
  page: { marginMm: 20 },
  type: { baseFont: 'inter', baseSizePt: 9, accentColor: '#111111' },
  letterhead: { logo: { place: 'left', widthMm: 60, heightMm: 20 }, contact: { visible: true, place: 'right' } },
  addressField: { form: 'B', window: 'left', returnAddressLine: true, foldMarks: true },
  table: { columns: ['position', 'description', 'quantityUnit', 'unitPrice', 'amount'] },
  payment: { scanToPayPlace: 'right' },
  footer: { columns: [[{ field: 'name' }, { field: 'address' }], [{ field: 'phone' }], [{ field: 'vatId' }]], onEveryPage: true, pageNumbers: true },
  followingPages: { logo: false },
};
const OPTIONS = {
  fonts: [
    { id: 'inter', label: 'Inter', kind: 'sans', scripts: ['latin', 'latin-ext', 'greek', 'cyrillic'], tabularFigures: true, styles: ['regular', 'bold', 'italic', 'boldItalic'] },
    { id: 'lora', label: 'Lora', kind: 'serif', scripts: ['latin', 'latin-ext', 'cyrillic'], tabularFigures: true, styles: ['regular', 'bold', 'italic', 'boldItalic'] },
  ],
  ranges: {
    marginMm: { min: 10, max: 30 },
    baseSizePt: { min: 8, max: 11 },
    logoWidthMm: { min: 10, max: 170 },
    logoHeightMm: { min: 5, max: 30 },
    logoHeightFormAMaxMm: 12,
    footerColumns: { min: 1, max: 4 },
    footerItemsPerColumnMax: 8,
    footerTextLength: { min: 1, max: 200 },
    minAccentContrast: 4.5,
    freeXMm: { min: 0, max: 210 },
    freeYMm: { min: 0, max: 297 },
    frameWidthMm: { min: 20, max: 190 },
    frameMaxHeightMm: { min: 5, max: 60 },
    extrasMax: 12,
    extraTextSizePt: { min: 5, max: 48 },
    extraTextLength: { min: 1, max: 500 },
    extraBodyWidthMm: { min: 10, max: 190 },
    extraBodyMaxHeightMm: { min: 5, max: 100 },
    extraSpaceAboveMm: { min: 0, max: 30 },
    infoCaptionSizePt: { min: 5, max: 14 },
    infoCaptionStandardPt: 7.5,
    guidesMax: 50,
    guideXMm: { min: 0, max: 210 },
    guideYMm: { min: 0, max: 297 },
  },
  areas: {
    A: { letterhead: { xMm: 0, yMm: 0, widthMm: 210, heightMm: 27 }, footer: { xMm: 0, yMm: 252, widthMm: 210, heightMm: 45 }, infoBlock: { xMm: 0, yMm: 0, widthMm: 210, heightMm: 160 } },
    B: { letterhead: { xMm: 0, yMm: 0, widthMm: 210, heightMm: 45 }, footer: { xMm: 0, yMm: 252, widthMm: 210, heightMm: 45 }, infoBlock: { xMm: 0, yMm: 0, widthMm: 210, heightMm: 160 } },
  },
  blockSizes: [
    { block: 'infoBlock', standardPt: 9, min: 6, max: 14 },
    { block: 'title', standardPt: 16, min: 9, max: 32 },
  ],
  lockedTableColumns: ['description', 'quantityUnit', 'unitPrice', 'amount'],
  optionalTableColumns: ['position'],
  footerFields: ['name', 'address', 'phone', 'email', 'web', 'vatId', 'taxNumber', 'companyRegister', 'accountHolder', 'iban', 'bic', 'footerText'],
  samples: ['short', 'several_pages', 'discount_advance', 'payment_code', 'long_recipient', 'estimate'],
  documentKinds: ['invoice', 'estimate', 'cancellation', 'advance', 'final'],
  requiredSellerStatements: ['name', 'address'],
};
const BUILT_IN = { builtIn: true, key: 'marie_standard', id: null, name: 'MARIE Standard', versionNo: null, isStandard: false, logoFileId: null, letterPaperFileId: null, letterPaperFollowingFileId: null, extraImageFileIds: {} };
const OWN = { builtIn: false, key: null, id: 'l-1', name: 'Briefpapier', versionNo: 2, isStandard: true, logoFileId: null, letterPaperFileId: null, letterPaperFollowingFileId: null, extraImageFileIds: {} };
const OTHER = { builtIn: false, key: null, id: 'l-2', name: 'Schlicht', versionNo: 1, isStandard: false, logoFileId: null, letterPaperFileId: null, letterPaperFollowingFileId: null, extraImageFileIds: {} };

const detailOf = (summary: { versionNo: number | null } & Record<string, unknown>, layout: object = BASE_LAYOUT) => ({
  ...summary,
  layout,
  versions: summary.versionNo === null ? [] : [{ versionNo: summary.versionNo, createdAt: '2026-12-11T09:00:00.000Z', createdBy: { type: 'user', id: 'u-1' }, ...{} }, ...(summary.versionNo > 1 ? [{ versionNo: 1, createdAt: '2026-12-10T09:00:00.000Z', createdBy: { type: 'user', id: 'u-1' } }] : [])],
});
// The panel is an accordion: a section is a button in its heading (id `layout-g-<section>`, a further element `layout-extra-<id>`).
type User = ReturnType<typeof userEvent.setup>;
const headingOf = (section: string): HTMLElement => {
  const heading = document.getElementById(section.startsWith('extra:') ? `layout-extra-${section.slice(6)}` : `layout-g-${section}`);
  if (heading === null) throw new Error(`no section ${section}`);
  return heading;
};
const containerOf = (section: string): HTMLElement => headingOf(section).closest('[data-section]') as HTMLElement;
async function openSection(user: User, section: string): Promise<HTMLElement> {
  await screen.findByTestId('layout-panel');
  if (headingOf(section).getAttribute('aria-expanded') !== 'true') await user.click(headingOf(section));
  return containerOf(section);
}

// base64 of three bytes
const PDF = (n: number) => ({ problems: [], contentBase64: btoa('x'.repeat(n)) });

function routes(overrides: Record<string, Handler> = {}, scopes?: string[]) {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView(scopes === undefined ? {} : { scopes })),
    [`${COMMANDS}layout.list`]: () => ok({ layouts: [BUILT_IN, OWN, OTHER] }),
    [`${COMMANDS}layout.options`]: () => ok(OPTIONS),
    [`${COMMANDS}font.list`]: () => ok({ fonts: [] }),
    [`${COMMANDS}layout.get`]: (call: Call) => ok(call.body.id === 'marie_standard' ? detailOf(BUILT_IN) : detailOf(OWN)),
    [`${COMMANDS}layout.preview`]: () => ok(PDF(3)),
    ...overrides,
  });
}

const WITH_FRAMES = {
  ...PDF(3),
  pageWidthMm: 210,
  pageHeightMm: 297,
  pageCount: 1,
  frames: [
    { element: 'logo', kind: 'logo', page: 1, xMm: 130.04, yMm: 12, widthMm: 60, heightMm: 20 },
    { element: 'contact', page: 1, xMm: 20, yMm: 10, widthMm: 70, heightMm: 24 },
    { element: 'footerColumn', index: 1, page: 1, xMm: 80, yMm: 270, widthMm: 50, heightMm: 15 },
  ],
};

describe('the layouts list', () => {
  it('lists the built-in and the own layouts and marks the standard', async () => {
    mockApi(routes());
    renderApp('/settings/layouts');
    const table = await screen.findByTestId('layouts-table');
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(4);
    expect(within(table).getByText('MARIE Standard')).toBeInTheDocument();
    expect(within(rows[2] as HTMLElement).getByText('Standard')).toBeInTheDocument();
    // The standard cannot be deleted or made the standard again; the built-in one cannot be renamed or deleted.
    expect(within(rows[2] as HTMLElement).queryByRole('button', { name: /Löschen/u })).toBeNull();
    expect(within(rows[1] as HTMLElement).queryByRole('button', { name: /Umbenennen/u })).toBeNull();
    expect(within(rows[1] as HTMLElement).getByRole('button', { name: 'Zum Standard machen: MARIE Standard' })).toBeInTheDocument();
  });

  it('makes a new layout as a copy, renames, sets the standard and deletes after a confirmation', async () => {
    const user = userEvent.setup();
    const api = mockApi(
      routes({
        [`${COMMANDS}layout.create`]: () => ok({ ...OTHER, id: 'l-3', name: 'Neu' }),
        [`${COMMANDS}layout.rename`]: (call) => ok({ ...OTHER, name: call.body.name }),
        [`${COMMANDS}layout.set_standard`]: () => ok({ layouts: [BUILT_IN, { ...OWN, isStandard: false }, { ...OTHER, isStandard: true }] }),
        [`${COMMANDS}layout.delete`]: () => ok({ ...OTHER, deleted: true }),
      }),
    );
    renderApp('/settings/layouts');
    const table = await screen.findByTestId('layouts-table');

    await user.click(within(table).getByRole('button', { name: 'Umbenennen: Schlicht' }));
    const rename = screen.getByRole('dialog');
    await user.clear(within(rename).getByLabelText('Name'));
    await user.type(within(rename).getByLabelText('Name'), 'Klar');
    await user.click(within(rename).getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.rename`)).toHaveLength(1));
    expect(api.callsTo(`${COMMANDS}layout.rename`)[0]?.body).toEqual({ id: 'l-2', name: 'Klar' });

    await user.click(within(table).getByRole('button', { name: 'Zum Standard machen: Schlicht' }));
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.set_standard`)).toHaveLength(1));
    expect(api.callsTo(`${COMMANDS}layout.set_standard`)[0]?.body).toEqual({ id: 'l-2' });

    await user.click(within(table).getByRole('button', { name: 'Löschen: Schlicht' }));
    const confirm = screen.getByRole('dialog');
    expect(within(confirm).getByText('Layout „Schlicht“ löschen?')).toBeInTheDocument();
    expect(api.callsTo(`${COMMANDS}layout.delete`)).toHaveLength(0);
    await user.click(within(confirm).getByRole('button', { name: 'Layout löschen' }));
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.delete`)).toHaveLength(1));
    expect(api.callsTo(`${COMMANDS}layout.delete`)[0]?.body).toEqual({ id: 'l-2' });

    await user.click(screen.getByRole('button', { name: 'Neues Layout' }));
    const created = screen.getByRole('dialog');
    await user.type(within(created).getByLabelText('Name'), 'Neu');
    await user.selectOptions(within(created).getByLabelText('Kopie von'), 'MARIE Standard');
    await user.click(within(created).getByRole('button', { name: 'Layout anlegen' }));
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.create`)).toHaveLength(1));
    expect(api.callsTo(`${COMMANDS}layout.create`)[0]?.body).toEqual({ name: 'Neu', copyFrom: 'marie_standard' });
    // The editor of the new layout opens.
    expect(await screen.findByRole('heading', { level: 1, name: /Layout/u })).toBeInTheDocument();
  });

  it('is read-only without the right to change invoices', async () => {
    mockApi(routes({}, ['invoices:read']));
    renderApp('/settings/layouts');
    const table = await screen.findByTestId('layouts-table');
    expect(screen.queryByRole('button', { name: 'Neues Layout' })).toBeNull();
    expect(within(table).queryByRole('button')).toBeNull();
    expect(within(table).getAllByRole('link', { name: /Ansehen/u })).toHaveLength(3);
  });

  it('shows a refusal of the server in words', async () => {
    const user = userEvent.setup();
    mockApi(routes({ [`${COMMANDS}layout.rename`]: () => fail(409, 'domain_error', 'taken', { code: 'layout_name_taken' }) }));
    renderApp('/settings/layouts');
    const table = await screen.findByTestId('layouts-table');
    await user.click(within(table).getByRole('button', { name: 'Umbenennen: Schlicht' }));
    await user.type(within(screen.getByRole('dialog')).getByLabelText('Name'), 'x');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Speichern' }));
    expect(await screen.findByText('Ein anderes Layout heißt schon so. Wählen Sie einen anderen Namen.')).toBeInTheDocument();
  });
});

describe('the layout editor', () => {
  it('asks the server for a preview of the changed layout, and saves it with the version it read', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes({ [`${COMMANDS}layout.update`]: () => ok({ ...OWN, versionNo: 3 }) }));
    renderApp('/settings/layouts/l-1');
    await screen.findByTestId('layout-panel');
    await waitFor(() => expect(screen.getByTestId('viewer-stub')).toHaveTextContent('bytes:3'));
    await openSection(user, 'type');
    const apply = screen.getByRole('button', { name: 'Übernehmen' });
    expect(apply).toBeDisabled();
    expect(api.callsTo(`${COMMANDS}layout.preview`)[0]?.body).toMatchObject({ sample: 'short', language: 'de', logoFileId: null });

    await user.selectOptions(screen.getByLabelText('Grundschrift'), 'lora');
    const accent = screen.getByLabelText('Akzentfarbe als Farbwert (#rrggbb)');
    await user.clear(accent);
    await user.type(accent, '#336699');
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout.type).toMatchObject({ accentColor: '#336699' }), { timeout: 3000 });
    expect(screen.getByRole('button', { name: 'Übernehmen' })).toBeEnabled();
    const last = api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body;
    expect(last.layout.type).toMatchObject({ baseFont: 'lora', accentColor: '#336699' });
    expect(last.layout.page).toEqual({ marginMm: 20 });

    await user.click(screen.getByRole('button', { name: 'Übernehmen' }));
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.update`)).toHaveLength(1));
    const body = api.callsTo(`${COMMANDS}layout.update`)[0]?.body;
    expect(body).toMatchObject({ id: 'l-1', expectedVersion: 2, logoFileId: null });
    expect(body.layout.type).toMatchObject({ baseFont: 'lora', accentColor: '#336699' });
  });

  it('keeps what was typed while the save runs, and what a failed save leaves', async () => {
    const user = userEvent.setup();
    let finish: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const api = mockApi(
      routes({
        [`${COMMANDS}layout.update`]: async () => {
          await gate;
          return ok({ ...OWN, versionNo: 3 });
        },
      }),
    );
    renderApp('/settings/layouts/l-1');
    await openSection(user, 'type');
    const accent = screen.getByLabelText('Akzentfarbe als Farbwert (#rrggbb)');
    await user.clear(accent);
    await user.type(accent, '#336699');
    await user.click(screen.getByRole('button', { name: 'Übernehmen' }));
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.update`)).toHaveLength(1));
    await user.clear(accent);
    await user.type(accent, '#112233');
    finish();
    await waitFor(() => expect(screen.getByTestId('layout-discard')).toBeEnabled());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Übernehmen' })).toBeEnabled());
    expect(screen.getByLabelText('Akzentfarbe als Farbwert (#rrggbb)')).toHaveValue('#112233');
  });

  it('offers "the name of a line in bold" and sends the setting with the layout', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes());
    renderApp('/settings/layouts/l-1');
    await screen.findByTestId('layout-panel');
    await openSection(user, 'type');
    const box = screen.getByLabelText('Bezeichnung einer Position fett drucken');
    expect(box).not.toBeChecked();
    await user.click(box);
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout.type).toMatchObject({ nameBold: true }), { timeout: 3000 });
  });

  it('shows problems in words, keeps the last page and refuses "Übernehmen"', async () => {
    const user = userEvent.setup();
    let calls = 0;
    const api = mockApi(
      routes({
        [`${COMMANDS}layout.preview`]: () => {
          calls += 1;
          return calls === 1 ? ok(PDF(5)) : ok({ problems: [{ code: 'seller_statement_missing', path: 'footer.columns', subject: 'name' }, { code: 'contrast_too_low', path: 'type.accentColor' }], contentBase64: null });
        },
      }),
    );
    renderApp('/settings/layouts/l-1');
    await waitFor(() => expect(screen.getByTestId('viewer-stub')).toHaveTextContent('bytes:5'));
    await openSection(user, 'type');
    await user.selectOptions(screen.getByLabelText('Grundschrift'), 'lora');
    const problems = await screen.findByTestId('layout-problems', {}, { timeout: 3000 });
    expect(within(problems).getByText(/Der Name des Unternehmens muss auf dem Beleg stehen \(Pflichtangabe\): in der Fußzeile, in der Absenderzeile oder im Briefkopf\./u)).toBeInTheDocument();
    // The last good page stays; nothing can be applied.
    expect(screen.getByTestId('viewer-stub')).toHaveTextContent('bytes:5');
    expect(screen.getByRole('button', { name: 'Übernehmen' })).toBeDisabled();
    // The contrast problem sits at its field too.
    expect(screen.getByLabelText('Akzentfarbe als Farbwert (#rrggbb)')).toHaveAttribute('aria-invalid', 'true');
    expect(api.callsTo(`${COMMANDS}layout.update`)).toHaveLength(0);
  });

  it('lets a slow old answer lose against a newer one', async () => {
    const user = userEvent.setup();
    let release: (() => void) | undefined;
    let calls = 0;
    mockApi(
      routes({
        [`${COMMANDS}layout.preview`]: async () => {
          calls += 1;
          if (calls === 2) {
            await new Promise<void>((resolve) => {
              release = resolve;
            });
            return ok(PDF(7));
          }
          return ok(PDF(calls === 1 ? 3 : 9));
        },
      }),
    );
    renderApp('/settings/layouts/l-1');
    await waitFor(() => expect(screen.getByTestId('viewer-stub')).toHaveTextContent('bytes:3'));
    await user.selectOptions(screen.getByLabelText('Grundschrift'), 'lora');
    await waitFor(() => expect(calls).toBe(2), { timeout: 3000 });
    await user.selectOptions(screen.getByLabelText('Grundschrift'), 'inter');
    await waitFor(() => expect(screen.getByTestId('viewer-stub')).toHaveTextContent('bytes:9'), { timeout: 3000 });
    release?.();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByTestId('viewer-stub')).toHaveTextContent('bytes:9');
  });

  it('moves a table column with the buttons and takes an optional one out', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes());
    renderApp('/settings/layouts/l-1');
    await openSection(user, 'table');
    const list = await screen.findByTestId('table-columns');
    await user.click(within(list).getByRole('button', { name: 'Spalte Menge nach vorn' }));
    await user.click(within(list).getByRole('checkbox', { name: 'Spalte Position zeigen' }));
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout.table.columns).toEqual(['quantityUnit', 'description', 'unitPrice', 'amount']), { timeout: 3000 });
  });

  it('edits the footer: add a field and free text, move and remove', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes());
    renderApp('/settings/layouts/l-1');
    await openSection(user, 'footer');
    const column = await screen.findByTestId('footer-column-2');
    await user.selectOptions(within(column).getByLabelText('Angabe hinzufügen (Spalte 2)'), 'E-Mail-Adresse');
    await user.click(within(column).getByRole('button', { name: 'Freien Text hinzufügen (Spalte 2)' }));
    await user.type(within(column).getByLabelText('Freier Text in Spalte 2, Eintrag 3'), 'Danke');
    await user.click(within(column).getByRole('button', { name: 'Eintrag 3 der Spalte 2 nach oben' }));
    await user.click(within(column).getByRole('button', { name: 'Eintrag 1 der Spalte 2 in die Spalte danach' }));
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout.footer.columns).toEqual([[{ field: 'name' }, { field: 'address' }], [{ text: 'Danke' }, { field: 'email' }], [{ field: 'vatId' }, { field: 'phone' }]]), { timeout: 3000 });
  });

  it('moves a whole footer column with the buttons (what dragging over the page does too)', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes());
    renderApp('/settings/layouts/l-1');
    await openSection(user, 'footer');
    const column = await screen.findByTestId('footer-column-1');
    await user.click(within(column).getByRole('button', { name: 'Spalte 1 nach rechts' }));
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout.footer.columns).toEqual([[{ field: 'phone' }], [{ field: 'name' }, { field: 'address' }], [{ field: 'vatId' }]]), { timeout: 3000 });
  });

  it('shows a version conflict and discards the changes with "Verwerfen"', async () => {
    const user = userEvent.setup();
    mockApi(routes({ [`${COMMANDS}layout.update`]: () => fail(409, 'domain_error', 'newer', { code: 'layout_version_conflict' }) }));
    renderApp('/settings/layouts/l-1');
    await openSection(user, 'type');
    await user.selectOptions(screen.getByLabelText('Grundschrift'), 'lora');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Übernehmen' })).toBeEnabled(), { timeout: 3000 });
    await user.click(screen.getByRole('button', { name: 'Verwerfen' }));
    expect(screen.getByLabelText('Grundschrift')).toHaveValue('inter');
    await user.selectOptions(screen.getByLabelText('Grundschrift'), 'lora');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Übernehmen' })).toBeEnabled(), { timeout: 3000 });
    await user.click(screen.getByRole('button', { name: 'Übernehmen' }));
    expect(await screen.findByText(/inzwischen eine neuere Version/u)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Neu laden' })).toBeInTheDocument();
  });

  it('lists the versions and brings an older one back as a new version', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes({ [`${COMMANDS}layout.restore_version`]: () => ok({ ...OWN, versionNo: 3 }) }));
    renderApp('/settings/layouts/l-1');
    await openSection(user, 'versions');
    const versions = await screen.findByTestId('layout-versions');
    expect(within(versions).getAllByRole('listitem')).toHaveLength(2);
    expect(within(versions).queryByRole('button', { name: 'Version 2 wiederherstellen' })).toBeNull();
    await user.click(within(versions).getByRole('button', { name: 'Version 1 wiederherstellen' }));
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.restore_version`)).toHaveLength(1));
    expect(api.callsTo(`${COMMANDS}layout.restore_version`)[0]?.body).toEqual({ id: 'l-1', versionNo: 1, expectedVersion: 2 });
  });

  it('opens the built-in layout read-only and offers a copy', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes({ [`${COMMANDS}layout.create`]: () => ok({ ...OTHER, id: 'l-9', name: 'MARIE Standard (Kopie)' }) }));
    renderApp('/settings/layouts/marie_standard');
    await openSection(user, 'type');
    expect(screen.getByLabelText('Grundschrift')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Übernehmen' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Kopie anlegen' }));
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.create`)).toHaveLength(1));
    expect(api.callsTo(`${COMMANDS}layout.create`)[0]?.body).toEqual({ name: 'MARIE Standard (Kopie)', copyFrom: 'marie_standard' });
  });

  it('is read-only for a person who may not change layouts', async () => {
    const user = userEvent.setup();
    mockApi(routes({}, ['invoices:read']));
    renderApp('/settings/layouts/l-1');
    await openSection(user, 'type');
    expect(screen.getByLabelText('Grundschrift')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Übernehmen' })).toBeNull();
  });
});

describe('the panes: one selection for the page and the panel', () => {
  const FRAMES_AND_PROBLEMS = (problems: object[] = []) => ({ ...WITH_FRAMES, problems });
  const expanded = (section: string): string | null => headingOf(section).getAttribute('aria-expanded');
  const openOnes = (): string[] => [...document.querySelectorAll('[data-section][data-open="true"]')].map((node) => node.getAttribute('data-section') ?? '');

  it('shows every section as a collapsed heading, and opens at most one at a time', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp('/settings/layouts/l-1');
    await screen.findByTestId('layout-panel');
    expect(['page', 'type', 'paper', 'following', 'logo', 'contact', 'address', 'info', 'title', 'text', 'table', 'totals', 'payment', 'footer', 'extrasAdd', 'guides', 'versions'].map(expanded)).toEqual(Array(17).fill('false'));
    // The heading is a button that names what it controls.
    expect(headingOf('type').tagName).toBe('BUTTON');
    expect(headingOf('type')).toHaveAttribute('aria-controls', 'layout-g-type-body');
    await user.click(headingOf('type'));
    expect(openOnes()).toEqual(['type']);
    await user.click(headingOf('footer'));
    expect(openOnes()).toEqual(['footer']);
    await user.click(headingOf('footer'));
    expect(openOnes()).toEqual([]);
  });

  it('keeps the order of the sections, and names the logo section after the business name while there is no logo', async () => {
    mockApi(routes());
    renderApp('/settings/layouts/l-1');
    await screen.findByTestId('layout-panel');
    const names = [...document.querySelectorAll('[data-section] > h3')].map((heading) => heading.textContent);
    expect(names).toEqual(['Seite', 'Schrift und Farbe', 'Briefpapier', 'Folgeseiten', 'Firmenname', 'Kontaktblock', 'Anschriftfeld', 'Belegdaten (Nummer, Datum …)', 'Titel', 'Texte und Hinweise', 'Positionstabelle', 'Summen', 'Zahlung', 'Fußzeile', 'Element hinzufügen', 'Hilfslinien', 'Versionen']);
  });

  it('opens only the section of a frame that is clicked, and marks the frame', async () => {
    const user = userEvent.setup();
    mockApi(routes({ [`${COMMANDS}layout.preview`]: () => ok(WITH_FRAMES) }));
    renderApp('/settings/layouts/l-1');
    await user.click(await screen.findByTestId('frame-contact'));
    expect(openOnes()).toEqual(['contact']);
    expect(screen.getByTestId('frame-contact')).toHaveAttribute('aria-current', 'true');
    expect(document.activeElement).toBe(headingOf('contact'));
    // A footer column opens the whole footer and marks that column.
    await user.click(screen.getByTestId('frame-footerColumn-1'));
    expect(openOnes()).toEqual(['footer']);
    expect(screen.getByTestId('footer-column-2')).toHaveAttribute('data-selected', 'true');
    expect(screen.getByTestId('footer-column-1')).not.toHaveAttribute('data-selected');
    expect(screen.getByTestId('frame-contact')).not.toHaveAttribute('aria-current');
  });

  it('names the logo frame of a stored logo and of the business name alike: both open the logo section', async () => {
    const user = userEvent.setup();
    mockApi(routes({ [`${COMMANDS}layout.preview`]: () => ok({ ...WITH_FRAMES, frames: [{ element: 'logo', kind: 'name', page: 1, xMm: 20, yMm: 12, widthMm: 60, heightMm: 10 }] }) }));
    renderApp('/settings/layouts/l-1');
    await user.click(await screen.findByTestId('frame-logo'));
    expect(openOnes()).toEqual(['logo']);
  });

  it('clears the selection and closes the section with Escape and with a click on a free spot of the page', async () => {
    const user = userEvent.setup();
    mockApi(routes({ [`${COMMANDS}layout.preview`]: () => ok(WITH_FRAMES) }));
    renderApp('/settings/layouts/l-1');
    await user.click(await screen.findByTestId('frame-logo'));
    expect(openOnes()).toEqual(['logo']);
    await user.keyboard('{Escape}');
    expect(openOnes()).toEqual([]);
    expect(screen.getByTestId('frame-logo')).not.toHaveAttribute('aria-current');
    await user.click(screen.getByTestId('frame-logo'));
    expect(openOnes()).toEqual(['logo']);
    // The page around the frames: a click there is a click on a free spot.
    await user.click(screen.getByTestId('layout-preview'));
    expect(openOnes()).toEqual([]);
    expect(screen.getByTestId('frame-logo')).not.toHaveAttribute('aria-current');
  });

  it('keeps the selection when a drag that began on a frame ends on a free spot (its click lands on the page)', async () => {
    const user = userEvent.setup();
    mockApi(routes({ [`${COMMANDS}layout.preview`]: () => ok(WITH_FRAMES) }));
    renderApp('/settings/layouts/l-1');
    const frame = await screen.findByTestId('frame-contact');
    await user.click(frame);
    fireEvent.pointerDown(frame, { clientX: 100, clientY: 40, button: 0, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 300, clientY: 90 });
    fireEvent.pointerUp(window);
    fireEvent.click(screen.getByTestId('layout-preview'));
    expect(openOnes()).toEqual(['contact']);
  });

  it('selects the frame of a section that is opened by its heading, and clears it when the heading closes it', async () => {
    const user = userEvent.setup();
    mockApi(routes({ [`${COMMANDS}layout.preview`]: () => ok(WITH_FRAMES) }));
    renderApp('/settings/layouts/l-1');
    await screen.findByTestId('frame-logo');
    await user.click(headingOf('logo'));
    expect(screen.getByTestId('frame-logo')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('frame-contact')).not.toHaveAttribute('aria-current');
    await user.click(headingOf('contact'));
    expect(screen.getByTestId('frame-logo')).not.toHaveAttribute('aria-current');
    expect(screen.getByTestId('frame-contact')).toHaveAttribute('aria-current', 'true');
    await user.click(headingOf('contact'));
    expect(screen.getByTestId('frame-contact')).not.toHaveAttribute('aria-current');
    // A section without a frame selects none.
    await user.click(headingOf('type'));
    expect(document.querySelector('[aria-current="true"]')).toBeNull();
  });

  it('has the panel on the right: the toolbar of the preview holds the sample, the document kind and the frames switch', async () => {
    mockApi(routes());
    renderApp('/settings/layouts/l-1');
    await screen.findByTestId('layout-panel');
    const toolbar = screen.getByTestId('layout-toolbar');
    expect(within(toolbar).getByLabelText('Beispiel')).toBeInTheDocument();
    expect(within(toolbar).getByLabelText('Belegart')).toBeInTheDocument();
    expect(within(toolbar).getByLabelText('Rahmen zeigen')).toBeInTheDocument();
    expect(within(screen.getByTestId('layout-panel')).queryByLabelText('Belegart')).toBeNull();
    // The page is as wide as the window (the shell reads the attribute from a direct child of its main element).
    expect(document.querySelector('[data-wide]')).not.toBeNull();
    // The bar with the state and the buttons belongs to the panel's pane, not to its scrolling part.
    expect(screen.getByRole('region', { name: 'Layout übernehmen oder verwerfen' }).parentElement).toBe(screen.getByTestId('layout-panel').closest('div[class*="panelPane"]'));
  });

  it('marks the heading of a collapsed section with an error or a hint, with a text for screen readers', async () => {
    mockApi(
      routes({
        [`${COMMANDS}layout.preview`]: () =>
          ok(
            FRAMES_AND_PROBLEMS([
              { severity: 'error', code: 'outside_area', path: 'letterhead.logo.free' },
              { severity: 'warning', code: 'elements_overlap', path: 'footer.columns' },
              { severity: 'warning', code: 'content_overflows', path: 'letterhead.contact.free' },
              { severity: 'error', code: 'contrast_too_low', path: 'type.accentColor' },
            ]),
          ),
      }),
    );
    renderApp('/settings/layouts/l-1');
    await waitFor(() => expect(screen.getByTestId('section-mark-logo')).toBeInTheDocument(), { timeout: 3000 });
    expect(expanded('logo')).toBe('false');
    expect(screen.getByTestId('section-mark-logo')).toHaveAttribute('data-mark', 'error');
    expect(screen.getByTestId('section-mark-type')).toHaveAttribute('data-mark', 'error');
    expect(screen.getByTestId('section-mark-contact')).toHaveAttribute('data-mark', 'hint');
    expect(screen.getByTestId('section-mark-footer')).toHaveAttribute('data-mark', 'hint');
    expect(screen.queryByTestId('section-mark-table')).toBeNull();
    expect(headingOf('logo')).toHaveAccessibleName('Firmenname, enthält einen Fehler');
    expect(headingOf('footer')).toHaveAccessibleName('Fußzeile, enthält einen Hinweis');
  });

  it('opens the section of a problem from the list, takes the focus to its heading and marks its frame', async () => {
    const user = userEvent.setup();
    mockApi(routes({ [`${COMMANDS}layout.preview`]: () => ok(FRAMES_AND_PROBLEMS([{ severity: 'error', code: 'outside_area', path: 'letterhead.contact.free' }, { severity: 'warning', code: 'elements_overlap', path: 'footer.columns' }])) }));
    renderApp('/settings/layouts/l-1');
    const problems = await screen.findByTestId('layout-problems', {}, { timeout: 3000 });
    await user.click(within(problems).getByRole('button', { name: /ganz im Briefkopf/u }));
    expect(openOnes()).toEqual(['contact']);
    expect(document.activeElement).toBe(headingOf('contact'));
    expect(screen.getByTestId('frame-contact')).toHaveAttribute('aria-current', 'true');
    // A hint opens its section as well.
    await user.click(within(screen.getByTestId('layout-hints')).getByRole('button'));
    expect(openOnes()).toEqual(['footer']);
  });
});

describe('free positions in the panel', () => {
  it('switches the logo to a free position from where it is drawn, edits the numbers, and switches back', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes({ [`${COMMANDS}layout.preview`]: () => ok(WITH_FRAMES) }));
    renderApp('/settings/layouts/l-1');
    await screen.findByTestId('layout-panel');
    await waitFor(() => expect(screen.getByTestId('viewer-stub')).toBeInTheDocument());
    await openSection(user, 'logo');
    expect(screen.queryByLabelText('Logo: Abstand von oben (mm)')).toBeNull();
    await user.click(within(screen.getByTestId('position-Logo')).getByRole('radio', { name: 'Freie Position' }));
    // Filled from the drawn frame: it is nearer to the right edge, so the anchor is right and x is measured from there.
    expect(screen.getByLabelText('Logo: Bezugsseite')).toHaveValue('right');
    expect(screen.getByLabelText('Logo: Abstand vom Seitenrand (mm)')).toHaveValue(20);
    expect(screen.getByLabelText('Logo: Abstand von oben (mm)')).toHaveValue(12);
    // The place is put aside while the position is free.
    expect(screen.getByLabelText('Platz des Logos')).toBeDisabled();
    await user.clear(screen.getByLabelText('Logo: Abstand von oben (mm)'));
    await user.type(screen.getByLabelText('Logo: Abstand von oben (mm)'), '15.5');
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout.letterhead.logo).toEqual({ place: 'left', widthMm: 60, heightMm: 20, free: { anchor: 'right', xMm: 20, yMm: 15.5 } }), { timeout: 3000 });

    await user.click(within(screen.getByTestId('position-Logo')).getByRole('radio', { name: 'Platz' }));
    expect(screen.getByLabelText('Platz des Logos')).toBeEnabled();
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout.letterhead.logo).toEqual({ place: 'left', widthMm: 60, heightMm: 20 }), { timeout: 3000 });
  });

  it('sets and clears the type size of a block, and an empty field follows the base size', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes());
    renderApp('/settings/layouts/l-1');
    await openSection(user, 'title');
    const title = await screen.findByLabelText('Titel: Schriftgröße (pt)');
    expect(title).toHaveValue(null);
    expect(title).toHaveAttribute('placeholder', '16');
    fireEvent.change(title, { target: { value: '22' } });
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout.type.sizes).toEqual({ title: 22 }), { timeout: 3000 });
    fireEvent.change(title, { target: { value: '' } });
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout.type).not.toHaveProperty('sizes'), { timeout: 3000 });
  });

  it('frees the block with the number and the dates with width and height, and puts the captions beside the values', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes());
    renderApp('/settings/layouts/l-1');
    const group = await openSection(user, 'info');
    await user.click(within(group).getByLabelText('Freie Position'));
    fireEvent.change(within(group).getByLabelText('Belegdaten: Breite (mm)'), { target: { value: '80' } });
    fireEvent.change(within(group).getByLabelText('Belegdaten: größte Höhe (mm)'), { target: { value: '30' } });
    await user.selectOptions(within(group).getByLabelText('Bezeichnung und Wert'), 'beside');
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout.infoBlock).toMatchObject({ arrangement: 'beside', free: { widthMm: 80, maxHeightMm: 30 } }), { timeout: 3000 });
    await user.selectOptions(within(group).getByLabelText('Bezeichnung und Wert'), 'above');
    await user.click(within(group).getByLabelText('Platz'));
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout).not.toHaveProperty('infoBlock'), { timeout: 3000 });
  });

  it('writes the vertical alignment of the document data and leaves top out', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes());
    renderApp('/settings/layouts/l-1');
    const group = await openSection(user, 'info');
    const select = within(group).getByLabelText('Vertikale Ausrichtung');
    expect(select).toHaveValue('top');
    await user.selectOptions(select, 'bottom');
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout.infoBlock).toEqual({ verticalAlign: 'bottom' }), { timeout: 3000 });
    expect(within(group).getByText(/Ohne freie Position endet der Block/)).toBeInTheDocument();
    await user.selectOptions(select, 'top');
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout).not.toHaveProperty('infoBlock'), { timeout: 3000 });
  });

  it('offers three arrangements of the document data and a size of the small caption, which spread does not use', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes());
    renderApp('/settings/layouts/l-1');
    const group = await openSection(user, 'info');
    const arrangement = within(group).getByLabelText('Bezeichnung und Wert');
    expect(within(arrangement).getAllByRole('option').map((option) => option.textContent)).toEqual(['Untereinander (Bezeichnung klein darüber)', 'Nebeneinander (Bezeichnung klein, Wert dahinter)', 'Links und rechts (gleiche Größe, Wert rechtsbündig)']);
    // The size of the values keeps the block size; the caption follows it: 7.5 at 9 points.
    expect(within(group).getByLabelText('Schriftgröße der Werte')).toHaveAttribute('placeholder', '9');
    const caption = within(group).getByLabelText('Schriftgröße der Bezeichnung (pt)');
    expect(caption).toHaveValue(null);
    expect(caption).toHaveAttribute('placeholder', '7,5');
    fireEvent.change(within(group).getByLabelText('Schriftgröße der Werte'), { target: { value: '12' } });
    expect(caption).toHaveAttribute('placeholder', '10');
    fireEvent.change(caption, { target: { value: '8' } });
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout.infoBlock).toEqual({ captionSizePt: 8 }), { timeout: 3000 });
    await user.selectOptions(arrangement, 'spread');
    expect(within(group).queryByLabelText('Schriftgröße der Bezeichnung (pt)')).toBeNull();
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout.infoBlock).toMatchObject({ arrangement: 'spread' }), { timeout: 3000 });
    await user.selectOptions(arrangement, 'above');
    fireEvent.change(within(group).getByLabelText('Schriftgröße der Bezeichnung (pt)'), { target: { value: '' } });
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout).not.toHaveProperty('infoBlock'), { timeout: 3000 });
  });

  it('writes the alignment of a footer column and takes it along when the column moves', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes({ [`${COMMANDS}layout.preview`]: () => ok(WITH_FRAMES) }));
    renderApp('/settings/layouts/l-1');
    await waitFor(() => expect(screen.getByTestId('viewer-stub')).toBeInTheDocument());
    await openSection(user, 'footer');
    const select = screen.getByLabelText('Ausrichtung (Spalte 1)');
    expect(select).toHaveValue('left');
    await user.selectOptions(select, 'right');
    const footer = () => api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout.footer;
    await waitFor(() => expect(footer().columnAlign).toEqual(['right', null, null]), { timeout: 3000 });
    await user.click(within(screen.getByTestId('footer-column-1')).getByRole('button', { name: 'Spalte 1 nach rechts' }));
    await waitFor(() => expect(footer().columnAlign).toEqual([null, 'right', null]), { timeout: 3000 });
    expect(screen.getByLabelText('Ausrichtung (Spalte 2)')).toHaveValue('right');
    // A removed column takes its alignment with it; without any the key is gone.
    await user.click(screen.getByRole('button', { name: 'Spalte 2 entfernen' }));
    await waitFor(() => expect(footer()).not.toHaveProperty('columnAlign'), { timeout: 3000 });
  });

  it('gives a footer column its frame at its own index, and frees the contact block with width and height', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes({ [`${COMMANDS}layout.preview`]: () => ok(WITH_FRAMES) }));
    renderApp('/settings/layouts/l-1');
    await waitFor(() => expect(screen.getByTestId('viewer-stub')).toBeInTheDocument());
    await openSection(user, 'footer');
    await user.click(within(screen.getByTestId('position-Fußzeile, Spalte 2')).getByRole('radio', { name: 'Freie Position' }));
    await openSection(user, 'contact');
    await user.click(within(screen.getByTestId('position-Kontaktblock')).getByRole('radio', { name: 'Freie Position' }));
    expect(screen.getByLabelText('Kontaktblock: Breite (mm)')).toHaveValue(70);
    await waitFor(
      () => {
        const layout = api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout;
        expect(layout.footer.columnFrames).toEqual([null, { anchor: 'right', xMm: 80, yMm: 270, widthMm: 50, maxHeightMm: 15 }, null]);
        expect(layout.letterhead.contact.free).toEqual({ anchor: 'left', xMm: 20, yMm: 10, widthMm: 70, maxHeightMm: 24 });
      },
      { timeout: 3000 },
    );
    // A column moved with its button takes its frame along.
    await openSection(user, 'footer');
    await user.click(within(screen.getByTestId('footer-column-2')).getByRole('button', { name: 'Spalte 2 nach rechts' }));
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout.footer.columnFrames?.[2]).toMatchObject({ xMm: 80 }), { timeout: 3000 });
    expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout.footer.columnFrames?.[1]).toBeNull();
  });

  it('shows warnings as notes and keeps "Übernehmen" for them, but errors keep it disabled', async () => {
    const user = userEvent.setup();
    let mode: 'warning' | 'error' = 'warning';
    mockApi(
      routes({
        [`${COMMANDS}layout.preview`]: () =>
          mode === 'warning'
            ? ok({ ...WITH_FRAMES, problems: [{ severity: 'warning', code: 'elements_overlap', path: 'letterhead' }, { severity: 'warning', code: 'content_overflows', path: 'letterhead.contact.free' }] })
            : ok({ problems: [{ severity: 'error', code: 'outside_area', path: 'letterhead.logo.free' }, { severity: 'error', code: 'covers_required', path: 'letterhead.contact.free' }], contentBase64: null, frames: [] }),
      }),
    );
    renderApp('/settings/layouts/l-1');
    await openSection(user, 'type');
    await user.selectOptions(screen.getByLabelText('Grundschrift'), 'lora');
    const hints = await screen.findByTestId('layout-hints', {}, { timeout: 3000 });
    expect(within(hints).getByText('Zwei Elemente überlappen einander.')).toBeInTheDocument();
    expect(within(hints).getByText(/Der Inhalt passt nicht ganz in den Rahmen; was nicht passt, wird nicht gedruckt\. Beim Ausstellen eines Belegs fragt MARIE dann nach\./u)).toBeInTheDocument();
    expect(screen.queryByTestId('layout-problems')).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Übernehmen' })).toBeEnabled(), { timeout: 3000 });

    mode = 'error';
    await user.selectOptions(screen.getByLabelText('Grundschrift'), 'inter');
    await user.selectOptions(screen.getByLabelText('Grundschrift'), 'lora');
    const problems = await screen.findByTestId('layout-problems', {}, { timeout: 3000 });
    expect(within(problems).getByText('Das Element muss ganz im Briefkopf bzw. in der Fußzeile liegen.')).toBeInTheDocument();
    expect(within(problems).getByText('Das Element verdeckt eine Pflichtangabe.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Übernehmen' })).toBeDisabled();
  });

  it('gives a document kind its own columns, edits and removes them, and asks for the preview of the kind', async () => {
    const user = userEvent.setup();
    let stored: object = BASE_LAYOUT;
    const api = mockApi(
      routes({
        [`${COMMANDS}layout.get`]: () => ok(detailOf(OWN, stored)),
        [`${COMMANDS}layout.update`]: (call) => {
          stored = call.body.layout;
          return ok({ ...OWN, versionNo: 3 });
        },
      }),
    );
    renderApp('/settings/layouts/l-1');
    await screen.findByTestId('layout-panel');
    const choice = screen.getByLabelText('Belegart');
    expect(headingOf('table')).toHaveAttribute('aria-expanded', 'false');
    expect(within(choice).getAllByRole('option').map((option) => option.textContent)).toEqual(['Alle Belege (Grundlayout)', 'Rechnung', 'Angebot', 'Stornobeleg', 'Anzahlungsrechnung', 'Schlussrechnung']);
    expect(api.callsTo(`${COMMANDS}layout.preview`)[0]?.body.documentKind).toBeUndefined();

    await user.selectOptions(choice, 'estimate');
    // Choosing a kind opens the table section, where its columns are.
    expect(headingOf('table')).toHaveAttribute('aria-expanded', 'true');
    // The other groups stay, fixed, with one sentence.
    expect(screen.getByTestId('layout-kind-note')).toHaveTextContent('für alle Belege gleich');
    expect(screen.getByLabelText('Grundschrift')).toBeDisabled();
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.documentKind).toBe('estimate'));
    expect(screen.queryByTestId('table-columns')).toBeNull();

    await user.click(screen.getByRole('checkbox', { name: 'Eigene Spalten für Angebot' }));
    const list = await screen.findByTestId('table-columns');
    expect(within(list).getAllByRole('listitem').map((item) => item.getAttribute('data-column'))).toEqual(['position', 'description', 'quantityUnit', 'unitPrice', 'amount']);
    await user.click(screen.getByRole('checkbox', { name: 'Spalte Position zeigen' }));
    expect(within(screen.getByLabelText('Belegart')).getByRole('option', { name: 'Angebot (eigene Spalten)' })).toBeInTheDocument();
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout.deviations).toEqual({ estimate: { table: { columns: ['description', 'quantityUnit', 'unitPrice', 'amount'] } } }), { timeout: 3000 });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Übernehmen' })).toBeEnabled(), { timeout: 3000 });
    await user.click(screen.getByRole('button', { name: 'Übernehmen' }));
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.update`)).toHaveLength(1));
    const saved = api.callsTo(`${COMMANDS}layout.update`)[0]?.body.layout;
    expect(saved.table.columns).toEqual(['position', 'description', 'quantityUnit', 'unitPrice', 'amount']);
    expect(saved.deviations.estimate.table.columns).toEqual(['description', 'quantityUnit', 'unitPrice', 'amount']);

    // Switching off takes the deviation away, and no empty `deviations` is sent.
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Eigene Spalten für Angebot' })).toBeChecked());
    await user.click(screen.getByRole('checkbox', { name: 'Eigene Spalten für Angebot' }));
    await waitFor(() => expect('deviations' in (api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout ?? {})).toBe(false), { timeout: 3000 });
    expect(screen.queryByTestId('table-columns')).toBeNull();
    await user.selectOptions(screen.getByLabelText('Belegart'), '');
    expect(screen.getByLabelText('Grundschrift')).toBeEnabled();
  });

  it('names the kind of a problem under a deviation', async () => {
    const user = userEvent.setup();
    mockApi(
      routes({
        [`${COMMANDS}layout.get`]: () => ok(detailOf(OWN, { ...BASE_LAYOUT, deviations: { estimate: { table: { columns: ['description'] } } } })),
        [`${COMMANDS}layout.preview`]: () => ok({ problems: [{ severity: 'error', code: 'column_missing', path: 'deviations.estimate.table.columns', subject: 'amount' }], contentBase64: null, frames: [] }),
      }),
    );
    renderApp('/settings/layouts/l-1');
    const problems = await screen.findByTestId('layout-problems');
    expect(within(problems).getByText('Die Spalte „Gesamtpreis“ der Tabelle fehlt; sie muss vorhanden sein. (Spalten für Angebot)')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Belegart'), 'estimate');
    expect(screen.getByRole('checkbox', { name: 'Eigene Spalten für Angebot' })).toBeChecked();
  });
});

describe('the letter paper group (slice 6)', () => {
  const WITH_PAPER = { ...OWN, letterPaperFileId: 'paper-1' };
  const paperRoutes = (extra: Record<string, Handler> = {}) => routes({ [`${COMMANDS}layout.get`]: () => ok(detailOf(WITH_PAPER, { ...BASE_LAYOUT, letterPaper: { followingPages: 'same', statesSeller: false } })), ...extra });

  it('shows no letter paper at first, with the hint that PNG or JPEG are accepted', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp('/settings/layouts/l-1');
    const group = await openSection(user, 'paper');
    expect(within(group).getByTestId('layout-paper-none')).toBeInTheDocument();
    expect(within(group).getByText(/PNG oder JPEG \(kein PDF\)/u)).toBeInTheDocument();
    expect(within(group).queryByLabelText(/Pflichtangaben meines Unternehmens/u)).toBeNull();
    // logo, contact block and footer are editable
    expect(screen.queryByTestId('layout-paper-replaces-head')).toBeNull();
    expect(screen.getByLabelText('Kontaktblock (Anschrift, Telefon, E-Mail, Web) im Briefkopf zeigen')).toBeEnabled();
  });

  it('uploads the image with the purpose letter paper, sends it with the preview and "Übernehmen", and then offers the following pages and the statement', async () => {
    const user = userEvent.setup({ applyAccept: false });
    const api = mockApi(routes({ 'POST /api/files/logo': () => ok({ fileId: 'paper-9' }), [`${COMMANDS}layout.update`]: () => ok({ ...OWN, versionNo: 3, letterPaperFileId: 'paper-9' }) }));
    renderApp('/settings/layouts/l-1');
    const group = await openSection(user, 'paper');
    await user.upload(within(group).getByLabelText('Briefpapier hochladen (PNG oder JPEG)'), new File([new Uint8Array([1, 2, 3])], 'papier.png', { type: 'image/png' }));
    expect(await within(group).findByTestId('layout-paper')).toBeInTheDocument();
    expect(api.callsTo('POST /api/files/logo')[0]?.headers.get('X-Marie-File-Purpose')).toBe('letter_paper');
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body).toMatchObject({ letterPaperFileId: 'paper-9', letterPaperFollowingFileId: null }), { timeout: 3000 });
    await user.click(within(group).getByLabelText(/Pflichtangaben meines Unternehmens/u));
    await user.selectOptions(within(group).getByLabelText('Folgeseiten'), 'own');
    expect(within(group).getByTestId('layout-paper-following-none')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Übernehmen' })).toBeEnabled(), { timeout: 3000 });
    await user.click(screen.getByRole('button', { name: 'Übernehmen' }));
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.update`)).toHaveLength(1));
    const body = api.callsTo(`${COMMANDS}layout.update`)[0]?.body;
    expect(body).toMatchObject({ letterPaperFileId: 'paper-9', letterPaperFollowingFileId: null });
    expect(body.layout.letterPaper).toEqual({ followingPages: 'own', statesSeller: true });
  });

  it('fixes logo, contact block and footer while a paper is set, and says so in both groups', async () => {
    const user = userEvent.setup();
    mockApi(paperRoutes());
    renderApp('/settings/layouts/l-1');
    await openSection(user, 'paper');
    expect(screen.getByTestId('layout-paper')).toHaveAttribute('src', '/api/organization/logo/paper-1');
    expect(screen.getByTestId('layout-paper-replaces-head')).toHaveTextContent('Logo, Kontaktblock und Fußzeile werden nicht gedruckt');
    expect(screen.getByTestId('layout-paper-replaces-contact')).toBeInTheDocument();
    expect(screen.getByTestId('layout-paper-replaces-footer')).toBeInTheDocument();
    expect(screen.getByLabelText('Kontaktblock (Anschrift, Telefon, E-Mail, Web) im Briefkopf zeigen')).toBeDisabled();
    expect(screen.getByLabelText('Platz des Logos')).toBeDisabled();
    expect(screen.getByLabelText('Breite des Logos (mm)')).toBeDisabled();
    expect(screen.queryByLabelText('Logo hochladen (PNG oder JPEG)')).toBeNull();
    expect(screen.getByLabelText('Kleines Logo im Kopf der Folgeseiten')).toBeDisabled();
    // the page itself stays editable
    expect(screen.getByLabelText('Seitenrand links und rechts (mm)')).toBeEnabled();
  });

  it('removes the paper again, and the other groups are free', async () => {
    const user = userEvent.setup();
    const api = mockApi(paperRoutes());
    renderApp('/settings/layouts/l-1');
    await openSection(user, 'paper');
    await user.click(screen.getByRole('button', { name: 'Briefpapier entfernen' }));
    expect(screen.getByTestId('layout-paper-none')).toBeInTheDocument();
    expect(screen.getByLabelText('Kontaktblock (Anschrift, Telefon, E-Mail, Web) im Briefkopf zeigen')).toBeEnabled();
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body).toMatchObject({ letterPaperFileId: null }), { timeout: 3000 });
  });

  it('says the new problems in words', async () => {
    mockApi(
      paperRoutes({
        [`${COMMANDS}layout.preview`]: () =>
          ok({
            ...PDF(3),
            problems: [
              { severity: 'warning', code: 'letter_paper_ratio', path: 'letterPaper', subject: 'first' },
              { severity: 'error', code: 'seller_statement_missing', path: 'letterPaper.statesSeller', subject: 'name' },
            ],
          }),
      }),
    );
    renderApp('/settings/layouts/l-1');
    expect(await screen.findByTestId('layout-hints')).toHaveTextContent('nicht das Seitenverhältnis von A4');
    expect(screen.getByTestId('layout-problems')).toHaveTextContent('Mit Briefpapier druckt MARIE');
    expect(screen.getByTestId('layout-problems')).toHaveTextContent('Bestätigen Sie unter „Briefpapier“');
  });
});


describe('own fonts (slice 6)', () => {
  const FONT = {
    id: 'f-1',
    name: 'Hausschrift',
    files: { regular: 'ff-1', bold: 'ff-2', italic: null, boldItalic: null },
    styles: ['regular', 'bold'],
    scripts: ['latin', 'latin-ext', 'cyrillic'],
    tabularFigures: true,
    fsType: 0,
    licenceConfirmedBy: { type: 'user', id: 'u-1' },
    licenceConfirmedAt: '2026-12-11T09:00:00.000Z',
    createdAt: '2026-12-11T09:00:00.000Z',
    usedBy: [] as Array<{ id: string; name: string }>,
  };
  const ttf = (name: string) => new File([new Uint8Array([0, 1, 0, 0, 1, 2, 3])], name, { type: 'font/ttf' });

  it('lists the own fonts with their styles, characters and use', async () => {
    mockApi(routes({ [`${COMMANDS}font.list`]: () => ok({ fonts: [FONT, { ...FONT, id: 'f-2', name: 'Alt', styles: ['regular'], tabularFigures: false, usedBy: [{ id: 'l-1', name: 'Briefpapier' }] }] }) }));
    renderApp('/settings/layouts');
    const table = await screen.findByTestId('fonts-table');
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(within(rows[1] as HTMLElement).getByText('Hausschrift')).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText('Normal, Fett')).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText('Latein, Latein erweitert, Kyrillisch')).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText('gleich breit')).toBeInTheDocument();
    expect(within(rows[2] as HTMLElement).getByText('nicht gleich breit')).toBeInTheDocument();
    expect(within(rows[2] as HTMLElement).getByText('Briefpapier')).toBeInTheDocument();
  });

  it('deletes a font after a confirmation, and does not offer it while a layout uses it', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes({ [`${COMMANDS}font.list`]: () => ok({ fonts: [FONT, { ...FONT, id: 'f-2', name: 'Alt', usedBy: [{ id: 'l-1', name: 'Briefpapier' }] }] }), [`${COMMANDS}font.delete`]: () => ok({ ...FONT, deleted: true }) }));
    renderApp('/settings/layouts');
    const table = await screen.findByTestId('fonts-table');
    await user.click(within(table).getByRole('button', { name: 'Schrift löschen: Alt' }));
    const inUse = screen.getByRole('dialog');
    expect(within(inUse).getByText(/noch in „Briefpapier“ verwendet/u)).toBeInTheDocument();
    expect(within(inUse).getByRole('button', { name: 'Schrift löschen' })).toBeDisabled();
    await user.click(within(inUse).getByRole('button', { name: 'Abbrechen' }));

    await user.click(within(table).getByRole('button', { name: 'Schrift löschen: Hausschrift' }));
    const confirm = screen.getByRole('dialog');
    expect(within(confirm).getByText('Schrift „Hausschrift“ löschen?')).toBeInTheDocument();
    expect(api.callsTo(`${COMMANDS}font.delete`)).toHaveLength(0);
    await user.click(within(confirm).getByRole('button', { name: 'Schrift löschen' }));
    await waitFor(() => expect(api.callsTo(`${COMMANDS}font.delete`)).toHaveLength(1));
    expect(api.callsTo(`${COMMANDS}font.delete`)[0]?.body).toEqual({ id: 'f-1' });
  });

  it('shows the list only without the right to change invoices', async () => {
    mockApi(routes({ [`${COMMANDS}font.list`]: () => ok({ fonts: [FONT] }) }, ['invoices:read']));
    renderApp('/settings/layouts');
    const table = await screen.findByTestId('fonts-table');
    expect(within(table).queryByRole('button')).toBeNull();
    expect(screen.queryByTestId('font-new-form')).toBeNull();
  });

  it('uploads the files with the purpose font and makes the font only with the statement about the licence', async () => {
    const user = userEvent.setup({ applyAccept: false });
    let uploads = 0;
    const api = mockApi(
      routes({
        'POST /api/files/logo': () => ok({ fileId: `file-${(uploads += 1)}` }),
        [`${COMMANDS}font.create`]: (call) => ok({ ...FONT, name: call.body.name }),
      }),
    );
    renderApp('/settings/layouts');
    const form = await screen.findByTestId('font-new-form');
    expect(within(form).getByText('Ich darf diese Schrift in Dokumente einbetten, die ich versende (Lizenz der Schrift).')).toBeInTheDocument();
    expect(within(form).getByText('MARIE liest nur die technischen Einbettungsangaben der Datei; ob Ihre Lizenz das Einbetten erlaubt, prüfen Sie selbst.')).toBeInTheDocument();
    const submit = within(form).getByRole('button', { name: 'Schrift hinzufügen' });
    await user.type(within(form).getByLabelText('Name der Schrift'), 'Neue Schrift');
    await user.upload(within(form).getByLabelText('Normal'), ttf('Regular.ttf'));
    await user.upload(within(form).getByLabelText('Fett'), ttf('Bold.ttf'));
    expect(submit).toBeDisabled();
    await user.click(within(form).getByRole('checkbox'));
    expect(submit).toBeEnabled();
    await user.click(submit);
    await waitFor(() => expect(api.callsTo(`${COMMANDS}font.create`)).toHaveLength(1));
    expect(api.callsTo('POST /api/files/logo').map((call) => call.headers.get('X-Marie-File-Purpose'))).toEqual(['font', 'font']);
    expect(api.callsTo(`${COMMANDS}font.create`)[0]?.body).toEqual({ name: 'Neue Schrift', regularFileId: 'file-1', boldFileId: 'file-2', licenceConfirmed: true });
    expect(await screen.findByTestId('font-new-done')).toHaveTextContent('Neue Schrift');
    expect(within(form).getByLabelText('Name der Schrift')).toHaveValue('');
  });

  it('names the file of the style the server refuses, in words', async () => {
    const user = userEvent.setup({ applyAccept: false });
    mockApi(
      routes({
        'POST /api/files/logo': () => ok({ fileId: 'file-x' }),
        [`${COMMANDS}font.create`]: () => fail(422, 'domain_error', 'The bold file lacks characters every document needs (missing: U+20AC). {"style":"bold","missing":"€\u00a0"}', { code: 'font_characters_missing' }),
      }),
    );
    renderApp('/settings/layouts');
    const form = await screen.findByTestId('font-new-form');
    await user.type(within(form).getByLabelText('Name der Schrift'), 'Zeichenarm');
    await user.upload(within(form).getByLabelText('Normal'), ttf('Regular.ttf'));
    await user.upload(within(form).getByLabelText('Fett'), ttf('Fett-Datei.ttf'));
    await user.click(within(form).getByRole('checkbox'));
    await user.click(within(form).getByRole('button', { name: 'Schrift hinzufügen' }));
    expect(await within(form).findByText('In der Datei „Fett-Datei.ttf“ (Fett) fehlen Zeichen, die jedes Dokument braucht: € geschütztes Leerzeichen.')).toBeInTheDocument();
  });

  it('says which file is no font when the upload is refused', async () => {
    const user = userEvent.setup({ applyAccept: false });
    mockApi(routes({ 'POST /api/files/logo': () => fail(415, 'unsupported_media_type', 'neither', { code: 'unsupported_file_type' }) }));
    renderApp('/settings/layouts');
    const form = await screen.findByTestId('font-new-form');
    await user.type(within(form).getByLabelText('Name der Schrift'), 'Kaputt');
    await user.upload(within(form).getByLabelText('Normal'), ttf('bild.png'));
    await user.click(within(form).getByRole('checkbox'));
    await user.click(within(form).getByRole('button', { name: 'Schrift hinzufügen' }));
    expect(await within(form).findByText('Die Datei „bild.png“ (Normal) ist keine lesbare TrueType- oder OpenType-Schrift (.ttf, .otf).')).toBeInTheDocument();
  });

  it('offers own fonts in a group of their own in the editor and says what a missing style does', async () => {
    const user = userEvent.setup();
    const api = mockApi(
      routes({
        [`${COMMANDS}layout.options`]: () => ok({ ...OPTIONS, fonts: [...OPTIONS.fonts, { id: 'own:f-1', label: 'Hausschrift', kind: 'own', scripts: ['latin', 'latin-ext'], tabularFigures: true, styles: ['regular'] }] }),
        [`${COMMANDS}layout.preview`]: () => ok({ ...PDF(3), problems: [{ severity: 'warning', code: 'font_style_missing', path: 'type.baseFont', subject: 'bold' }] }),
      }),
    );
    renderApp('/settings/layouts/l-1');
    await openSection(user, 'type');
    const select = screen.getByLabelText('Grundschrift');
    const group = within(select).getByRole('group', { name: 'Eigene Schriften' });
    expect(within(group).getByRole('option', { name: 'Hausschrift' })).toBeInTheDocument();
    expect(within(select).getByRole('option', { name: 'Inter (serifenlos)' })).toBeInTheDocument();
    await user.selectOptions(select, 'own:f-1');
    expect(await screen.findByText(/Für Fett, Kursiv, Fett kursiv gibt es keine Datei/u)).toBeInTheDocument();
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout.type.baseFont).toBe('own:f-1'), { timeout: 3000 });
    expect(await screen.findByTestId('layout-hints')).toHaveTextContent('Für die gewählte eigene Schrift fehlt die fette Datei');
  });
});

describe('the group "Zusätzliche Elemente" (slice 6)', () => {
  // The "add" section holds the buttons and the count; every element is a section of its own.
  const groupOf = async (user: User): Promise<HTMLElement> => openSection(user, 'extrasAdd');
  const TEXT_EXTRA = { id: 'e1', area: 'letterhead', kind: 'text', anchor: 'left', xMm: 90, yMm: 8, widthMm: 30, maxHeightMm: 12, text: 'Beratung mit Handschlag', size: 'normal', bold: false, color: 'text', align: 'left' };
  const IMAGE_EXTRA = { id: 'e2', area: 'bodyEnd', kind: 'image', place: 'right', widthMm: 40, maxHeightMm: 25, spaceAboveMm: 6 };
  const withExtras = (extras: object[], files: Record<string, string> = {}) => routes({ [`${COMMANDS}layout.get`]: () => ok({ ...detailOf(OWN, { ...BASE_LAYOUT, extras }), extraImageFileIds: files }) });

  it('shows no element at first and adds a text and an image at the end of the body', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes());
    renderApp('/settings/layouts/l-1');
    const group = await groupOf(user);
    expect(within(group).getByText('Noch keine zusätzlichen Elemente.')).toBeInTheDocument();
    expect(within(group).getByTestId('extras-count')).toHaveTextContent('0 von 12 Elementen');
    await user.click(within(group).getByRole('button', { name: 'Text hinzufügen' }));
    await user.click(within(group).getByRole('button', { name: 'Bild hinzufügen' }));
    expect(within(group).getByTestId('extras-count')).toHaveTextContent('2 von 12 Elementen');
    // Every element is a section of its own, named by its number.
    const cards = screen.getAllByTestId(/^extra-card-/u);
    expect(cards.map((card) => card.getAttribute('data-kind'))).toEqual(['text', 'image']);
    expect(screen.getByRole('heading', { name: 'Text 1' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Bild 1' })).toBeInTheDocument();
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout.extras).toHaveLength(2), { timeout: 3000 });
    expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout.extras[0]).toEqual({ id: 'e1', area: 'bodyEnd', place: 'left', widthMm: 100, maxHeightMm: 20, spaceAboveMm: 6, kind: 'text', text: 'Ihr Text', size: 'normal', bold: false, color: 'text', align: 'left' });
  });

  it('edits a text element, moves it to the letterhead and sends the layout with "Übernehmen"', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes({ [`${COMMANDS}layout.update`]: () => ok({ ...OWN, versionNo: 3 }) }));
    renderApp('/settings/layouts/l-1');
    const add = await groupOf(user);
    await user.click(within(add).getByRole('button', { name: 'Text hinzufügen' }));
    const group = await openSection(user, 'extra:e1');
    const text = within(group).getByLabelText('Text 1: Text');
    await user.clear(text);
    await user.type(text, 'Mitglied der Kammer');
    // The size is a number: the one the text has now, then the one typed.
    expect(within(group).getByLabelText('Text 1: Schriftgröße (pt)')).toHaveValue(9);
    fireEvent.change(within(group).getByLabelText('Text 1: Schriftgröße (pt)'), { target: { value: '14' } });
    await user.click(within(group).getByLabelText('Text 1: fett'));
    await user.selectOptions(within(group).getByLabelText('Text 1: Ort'), 'letterhead');
    // the fields of a free frame replace the fields of the end of the body
    expect(within(group).getByLabelText('Text 1: Bezugsseite')).toBeInTheDocument();
    expect(within(group).queryByLabelText('Text 1: Abstand nach oben (mm)')).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Übernehmen' })).toBeEnabled(), { timeout: 3000 });
    await user.click(screen.getByRole('button', { name: 'Übernehmen' }));
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.update`)).toHaveLength(1));
    const body = api.callsTo(`${COMMANDS}layout.update`)[0]?.body;
    expect(body.extraImageFileIds).toEqual({});
    expect(body.layout.extras).toEqual([{ id: 'e1', area: 'letterhead', anchor: 'left', xMm: 20, yMm: 2, widthMm: 100, maxHeightMm: 20, kind: 'text', text: 'Mitglied der Kammer', size: 'normal', sizePt: 14, bold: true, color: 'text', align: 'left' }]);
  });

  it('uploads the image of an element, sends the file map, and takes the file out when the element is removed', async () => {
    const user = userEvent.setup({ applyAccept: false });
    const api = mockApi({ ...withExtras([IMAGE_EXTRA]), 'POST /api/files/logo': () => ok({ fileId: 'img-7' }) });
    renderApp('/settings/layouts/l-1');
    const group = await openSection(user, 'extra:e2');
    await user.upload(within(group).getByLabelText('Bild hochladen (PNG oder JPEG)'), new File([new Uint8Array([1, 2, 3])], 'siegel.png', { type: 'image/png' }));
    expect(await within(group).findByTestId('extra-image-e2')).toBeInTheDocument();
    // the limits and the purpose of a logo: no purpose header
    expect(api.callsTo('POST /api/files/logo')[0]?.headers.get('X-Marie-File-Purpose')).toBeNull();
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body).toMatchObject({ extraImageFileIds: { e2: 'img-7' } }), { timeout: 3000 });
    await user.click(within(group).getByTestId('extra-remove-e2'));
    expect(screen.queryByTestId('extra-card-e2')).toBeNull();
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout.extras).toBeUndefined(), { timeout: 3000 });
    expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body).toMatchObject({ extraImageFileIds: {} });
  });

  it('shows the saved elements with their image, and keeps the map aligned when another element is removed', async () => {
    const user = userEvent.setup();
    const api = mockApi(withExtras([TEXT_EXTRA, IMAGE_EXTRA], { e2: 'img-1' }));
    renderApp('/settings/layouts/l-1');
    const image = await openSection(user, 'extra:e2');
    expect(within(image).getByTestId('extra-image-e2')).toHaveAttribute('src', '/api/organization/logo/img-1');
    const text = await openSection(user, 'extra:e1');
    expect(within(text).getByLabelText('Text 1: Text')).toHaveValue('Beratung mit Handschlag');
    await user.click(within(text).getByTestId('extra-remove-e1'));
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.layout.extras).toHaveLength(1), { timeout: 3000 });
    expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body).toMatchObject({ extraImageFileIds: { e2: 'img-1' } });
  });

  it('says the problems of an element in words, at its card', async () => {
    mockApi(
      {
        ...withExtras([TEXT_EXTRA, IMAGE_EXTRA]),
        [`${COMMANDS}layout.preview`]: () =>
          ok({
            ...PDF(3),
            problems: [
              { severity: 'error', code: 'extra_image_missing', path: 'extras.1', subject: 'e2' },
              { severity: 'warning', code: 'content_overflows', path: 'extras.0', subject: 'extra.e1' },
              { severity: 'error', code: 'value_out_of_range', path: 'extras.0.widthMm' },
            ],
          }),
      },
    );
    renderApp('/settings/layouts/l-1');
    const user = userEvent.setup();
    await openSection(user, 'extra:e2');
    await openSection(user, 'extra:e1');
    await waitFor(() => expect(within(screen.getByTestId('extra-card-e2')).getByTestId('extra-problem')).toHaveTextContent('Bilddatei'), { timeout: 3000 });
    const first = screen.getByTestId('extra-card-e1');
    expect(first).toHaveTextContent('Beim Ausstellen eines Belegs fragt MARIE dazu nicht nach');
    expect(first).toHaveTextContent('Zusätzliches Element 1: Breite');
  });

  it('offers no change to a person who may not change layouts', async () => {
    const user = userEvent.setup();
    mockApi(routes({}, ['invoices:read']));
    renderApp('/settings/layouts/l-1');
    const group = await groupOf(user);
    expect(within(group).queryByRole('button', { name: 'Text hinzufügen' })).toBeNull();
  });
});

describe('a layout as a file (slice 6)', () => {
  const FILE = () => new File(['{"format":"marie-layout"}'], 'Reich.marie-layout.json', { type: 'application/json' });
  const IMPORTED = { ...OTHER, id: 'l-9', name: 'Reich', versionNo: 1 };

  it('offers "Als Datei speichern" per layout as a download of the server route, with the hint on own fonts, also to a reader', async () => {
    mockApi(routes({}, ['invoices:read']));
    renderApp('/settings/layouts');
    const table = await screen.findByTestId('layouts-table');
    expect(within(table).getByRole('link', { name: 'Als Datei speichern: Schlicht' })).toHaveAttribute('href', '/api/layouts/l-2/export');
    expect(within(table).getByRole('link', { name: 'Als Datei speichern: MARIE Standard' })).toHaveAttribute('href', '/api/layouts/marie_standard/export');
    expect(within(table).getAllByRole('link', { name: /Als Datei speichern/u })[0]).toHaveAttribute('download');
    expect(screen.getByText(/Eigene Schriften sind nicht Teil der Datei/u)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Layout aus Datei anlegen' })).toBeNull();
  });

  it('sends the file with the name, and shows the new layout, a replaced font and the warnings', async () => {
    const user = userEvent.setup({ applyAccept: false });
    const api = mockApi(
      routes({
        'POST /api/layouts/import': () => ok({ created: true, layout: IMPORTED, replacedFonts: ['Hausschrift'], problems: [{ severity: 'warning', code: 'elements_overlap', path: 'extras.0' }] }),
      }),
    );
    renderApp('/settings/layouts');
    await user.click(await screen.findByRole('button', { name: 'Layout aus Datei anlegen' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Layout anlegen' })).toBeDisabled();
    await user.upload(within(dialog).getByLabelText('Layout-Datei'), FILE());
    await user.type(within(dialog).getByLabelText(/^Name/u), 'Reich');
    await user.click(within(dialog).getByRole('button', { name: 'Layout anlegen' }));
    await waitFor(() => expect(api.callsTo('POST /api/layouts/import')).toHaveLength(1));
    expect(api.callsTo('POST /api/layouts/import')[0]?.headers.get('X-Marie-Layout-Name')).toBe('Reich');
    const notice = await screen.findByTestId('layout-import-notice');
    expect(notice).toHaveTextContent('Das Layout „Reich“ wurde angelegt.');
    expect(screen.getByRole('link', { name: 'Layout „Reich“ öffnen' })).toHaveAttribute('href', '/settings/layouts/l-9');
    expect(screen.getByTestId('layout-import-font')).toHaveTextContent('Die Schrift „Hausschrift“ gibt es hier nicht; das Layout verwendet stattdessen Inter. Laden Sie die Schrift unter „Eigene Schriften“ hoch und wählen Sie sie im Layout.');
    expect(screen.getByText('Zwei Elemente überlappen einander.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Hinweis schließen' }));
    expect(screen.queryByTestId('layout-import-notice')).toBeNull();
  });

  it('shows the problems of a refused layout in the words of the editor and keeps the dialog open', async () => {
    const user = userEvent.setup({ applyAccept: false });
    mockApi(routes({ 'POST /api/layouts/import': () => ok({ created: false, layout: null, replacedFonts: [], problems: [{ severity: 'error', code: 'contrast_too_low', path: 'type.accentColor' }] }) }));
    renderApp('/settings/layouts');
    await user.click(await screen.findByRole('button', { name: 'Layout aus Datei anlegen' }));
    const dialog = screen.getByRole('dialog');
    await user.upload(within(dialog).getByLabelText('Layout-Datei'), FILE());
    await user.click(within(dialog).getByRole('button', { name: 'Layout anlegen' }));
    const problems = await within(dialog).findByTestId('layout-import-problems');
    expect(problems).toHaveTextContent('Die Akzentfarbe');
    expect(screen.queryByTestId('layout-import-notice')).toBeNull();
  });

  it('shows a file MARIE does not read in words', async () => {
    const user = userEvent.setup({ applyAccept: false });
    mockApi(routes({ 'POST /api/layouts/import': () => fail(422, 'domain_error', 'bad', { code: 'layout_file_unsupported' }) }));
    renderApp('/settings/layouts');
    await user.click(await screen.findByRole('button', { name: 'Layout aus Datei anlegen' }));
    const dialog = screen.getByRole('dialog');
    await user.upload(within(dialog).getByLabelText('Layout-Datei'), FILE());
    await user.click(within(dialog).getByRole('button', { name: 'Layout anlegen' }));
    expect(await within(dialog).findByText('Diese Datei hat ein Format oder eine Version, die diese MARIE-Version nicht lesen kann.')).toBeInTheDocument();
  });
});

describe('the guides section', () => {
  const listed = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-guide-row]')];

  it('adds guides in the middle of the page (moved on by 5 mm), edits their place, saves them and keeps them out of the preview request', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes({ [`${COMMANDS}layout.update`]: () => ok({ ...OWN, versionNo: 3 }) }));
    renderApp('/settings/layouts/l-1');
    const section = await openSection(user, 'guides');
    expect(within(section).getByTestId('guides-none')).toBeInTheDocument();
    await user.click(within(section).getByRole('button', { name: 'Senkrechte hinzufügen' }));
    await user.click(within(section).getByRole('button', { name: 'Senkrechte hinzufügen' }));
    await user.click(within(section).getByRole('button', { name: 'Waagrechte hinzufügen' }));
    const rows = listed();
    expect(rows.map((row) => (within(row).getByRole('spinbutton') as HTMLInputElement).value)).toEqual(['105', '110', '148.5']);
    expect(within(rows[0]!).getByLabelText('Senkrechte Hilfslinie 1: Abstand vom linken Rand (mm)')).toBeInTheDocument();
    expect(within(rows[2]!).getByLabelText('Waagrechte Hilfslinie 1: Abstand vom oberen Rand (mm)')).toBeInTheDocument();
    // Two or more: all of them can be deleted at once.
    expect(within(section).getByRole('button', { name: 'Alle löschen' })).toBeInTheDocument();

    await user.clear(within(rows[0]!).getByRole('spinbutton'));
    await user.type(within(rows[0]!).getByRole('spinbutton'), '20.5');
    await waitFor(() => expect(screen.getByTestId('layout-apply')).toBeEnabled(), { timeout: 3000 });
    await user.click(screen.getByTestId('layout-apply'));
    await waitFor(() => expect(api.callsTo(`${COMMANDS}layout.update`)).toHaveLength(1));
    expect(api.callsTo(`${COMMANDS}layout.update`)[0]?.body.layout.guides).toEqual([{ axis: 'vertical', atMm: 20.5 }, { axis: 'vertical', atMm: 110 }, { axis: 'horizontal', atMm: 148.5 }]);
    // Every preview request leaves the guides out.
    for (const call of api.callsTo(`${COMMANDS}layout.preview`)) expect(call.body.layout).not.toHaveProperty('guides');
  });

  it('puts the focus on the next row\'s delete button after a delete, and on the add button after the last one', async () => {
    const user = userEvent.setup();
    mockApi(routes({ [`${COMMANDS}layout.get`]: () => ok(detailOf(OWN, { ...BASE_LAYOUT, guides: [{ axis: 'vertical', atMm: 10 }, { axis: 'vertical', atMm: 20 }, { axis: 'horizontal', atMm: 30 }] })) }));
    renderApp('/settings/layouts/l-1');
    const section = await openSection(user, 'guides');
    await user.click(within(section).getByRole('button', { name: 'Löschen senkrechte Hilfslinie 1' }));
    expect(listed()).toHaveLength(2);
    expect(document.activeElement).toBe(within(section).getByRole('button', { name: 'Löschen senkrechte Hilfslinie 1' }));
    await user.click(within(section).getByRole('button', { name: 'Löschen waagrechte Hilfslinie 1' }));
    // The deleted one was the last row: the focus goes to the add button of its direction.
    expect(document.activeElement).toBe(within(section).getByRole('button', { name: 'Waagrechte hinzufügen' }));
    expect(listed()).toHaveLength(1);
  });

  it('is equal to the saved state again when the last guide is removed', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp('/settings/layouts/l-1');
    const section = await openSection(user, 'guides');
    await user.click(within(section).getByRole('button', { name: 'Waagrechte hinzufügen' }));
    expect(screen.getByTestId('layout-state')).toHaveTextContent('Nicht übernommen');
    await user.click(within(section).getByRole('button', { name: 'Löschen waagrechte Hilfslinie 1' }));
    expect(screen.getByTestId('layout-state')).not.toHaveTextContent('Nicht übernommen');
  });

  it('shows and hides the guides on the page with a check box that adding switches on', async () => {
    const user = userEvent.setup();
    mockApi(routes({ [`${COMMANDS}layout.preview`]: () => ok(WITH_FRAMES) }));
    renderApp('/settings/layouts/l-1');
    const section = await openSection(user, 'guides');
    await screen.findByTestId('ruler-top');
    await user.click(within(section).getByRole('button', { name: 'Senkrechte hinzufügen' }));
    expect(screen.getByTestId('guide-0')).toBeInTheDocument();
    const show = within(section).getByRole('checkbox', { name: 'Hilfslinien zeigen' });
    expect(show).toBeChecked();
    await user.click(show);
    expect(screen.queryByTestId('guide-0')).not.toBeInTheDocument();
    await user.click(within(section).getByRole('button', { name: 'Waagrechte hinzufügen' }));
    expect(show).toBeChecked();
    expect(screen.getByTestId('guide-1')).toBeInTheDocument();
  });

  it('highlights the row of the guide chosen on the page and opens the section; a row that gets the focus chooses its guide', async () => {
    const user = userEvent.setup();
    mockApi(routes({ [`${COMMANDS}layout.preview`]: () => ok(WITH_FRAMES), [`${COMMANDS}layout.get`]: () => ok(detailOf(OWN, { ...BASE_LAYOUT, guides: [{ axis: 'vertical', atMm: 10 }, { axis: 'horizontal', atMm: 30 }] })) }));
    renderApp('/settings/layouts/l-1');
    await screen.findByTestId('guide-hit-1');
    fireEvent.click(screen.getByTestId('frame-contact'));
    fireEvent.pointerDown(screen.getByTestId('guide-hit-1'), { clientX: 10, clientY: 60, button: 0, pointerId: 1 });
    fireEvent.pointerUp(window);
    await waitFor(() => expect(headingOf('guides')).toHaveAttribute('aria-expanded', 'true'));
    expect(screen.getByTestId('guide-1')).toHaveAttribute('data-selected', 'true');
    expect(listed()[1]).toHaveAttribute('data-selected', 'true');
    expect(document.activeElement).toBe(headingOf('guides'));
    await user.click(within(listed()[0]!).getByRole('spinbutton'));
    expect(listed()[0]).toHaveAttribute('data-selected', 'true');
    expect(screen.getByTestId('guide-0')).toHaveAttribute('data-selected', 'true');
  });

  it('shows the guides without a way to change them in a layout that cannot be changed', async () => {
    const user = userEvent.setup();
    mockApi(routes({ [`${COMMANDS}layout.get`]: () => ok(detailOf(BUILT_IN, { ...BASE_LAYOUT, guides: [{ axis: 'vertical', atMm: 10 }] })) }));
    renderApp('/settings/layouts/marie_standard');
    const section = await openSection(user, 'guides');
    expect(within(section).queryByRole('button', { name: 'Senkrechte hinzufügen' })).toBeNull();
    expect(within(section).queryByRole('button', { name: /Löschen/u })).toBeNull();
    expect(within(section).getByRole('spinbutton')).toBeDisabled();
  });

  it('shows the sentence on the rulers in a wide window only', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp('/settings/layouts/l-1');
    const section = await openSection(user, 'guides');
    expect(within(section).getByText(/aus dem oberen oder linken Lineal/u)).toBeInTheDocument();
  });
});

const DRAWING = {
  problems: [],
  contentBase64: null,
  drawing: { widthPt: 595.28, heightPt: 841.89, pages: [{ ops: [] }, { ops: [] }], glyphs: {}, images: {} },
  pageWidthMm: 210,
  pageHeightMm: 297,
  pageCount: 2,
  frames: [],
};

describe('the fast preview', () => {
  it('is the default, asks for a drawing and says which images it has, and the box "PDF-Vorschau" switches to the real PDF and is remembered', async () => {
    globalThis.localStorage.clear();
    const user = userEvent.setup();
    const api = mockApi(routes({ [`${COMMANDS}layout.preview`]: (call: Call) => ok(call.body.output === 'drawing' ? DRAWING : PDF(4)) }));
    renderApp('/settings/layouts/l-1');
    await screen.findByTestId('layout-panel');
    const box = screen.getByRole('checkbox', { name: /PDF-Vorschau/u });
    expect(box).not.toBeChecked();
    await waitFor(() => expect(screen.getByTestId('viewer-stub')).toHaveTextContent('drawn:2'));
    expect(api.callsTo(`${COMMANDS}layout.preview`)[0]?.body).toMatchObject({ output: 'drawing', knownImages: [] });
    // the frames box stands beside it
    expect(screen.getByRole('checkbox', { name: /Rahmen zeigen/u })).toBeChecked();

    await user.click(box);
    expect(globalThis.localStorage.getItem('marie.layouts.pdfPreview')).toBe('on');
    // the real PDF is asked for at once, and the drawing stays until it is there
    await waitFor(() => expect(screen.getByTestId('viewer-stub')).toHaveTextContent('bytes:4'));
    expect(api.callsTo(`${COMMANDS}layout.preview`).at(-1)?.body.output).toBeUndefined();
    await user.click(box);
    expect(globalThis.localStorage.getItem('marie.layouts.pdfPreview')).toBe('off');
    await waitFor(() => expect(screen.getByTestId('viewer-stub')).toHaveTextContent('drawn:2'));
  });

  it('starts as the real PDF when the box was switched on before', async () => {
    mockApi(routes({ [`${COMMANDS}layout.preview`]: (call: Call) => ok(call.body.output === 'drawing' ? DRAWING : PDF(4)) }));
    renderApp('/settings/layouts/l-1');
    expect(await screen.findByRole('checkbox', { name: /PDF-Vorschau/u })).toBeChecked();
    await waitFor(() => expect(screen.getByTestId('viewer-stub')).toHaveTextContent('bytes:4'));
  });

  it('keeps the bar calm while a page is drawn again: no "Wird geprüft", "Übernehmen" stays enabled, and the circle carries the sentence for a screen reader', async () => {
    const user = userEvent.setup();
    let calls = 0;
    let release: (() => void) | undefined;
    mockApi(
      routes({
        [`${COMMANDS}layout.preview`]: async () => {
          calls += 1;
          if (calls === 2) await new Promise<void>((resolve) => (release = resolve));
          return ok(PDF(3));
        },
      }),
    );
    renderApp('/settings/layouts/l-1');
    await waitFor(() => expect(screen.getByTestId('viewer-stub')).toHaveTextContent('bytes:3'));
    await openSection(user, 'type');
    await user.selectOptions(screen.getByLabelText('Grundschrift'), 'lora');
    await waitFor(() => expect(calls).toBe(2), { timeout: 3000 });
    // the second answer is held: the page is "drawn again"
    expect(screen.getByTestId('layout-preview-state')).toHaveTextContent('Die Vorschau wird neu gezeichnet …');
    expect(screen.getByTestId('layout-preview-state')).toHaveAttribute('data-busy', 'true');
    expect(screen.getByTestId('layout-state')).toHaveTextContent('Nicht übernommene Änderungen');
    expect(screen.getByTestId('layout-state')).not.toHaveTextContent('geprüft');
    expect(screen.getByRole('button', { name: 'Übernehmen' })).toBeEnabled();
    release?.();
    await waitFor(() => expect(screen.getByTestId('layout-preview-state')).toHaveTextContent(/^$/u));
    expect(screen.getByTestId('layout-preview-state')).not.toHaveAttribute('data-busy');
  });

  it('closes decoded ImageBitmaps when the layout preview unmounts (H-11)', async () => {
    globalThis.localStorage.clear();
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ close })));
    const withImage = {
      ...DRAWING,
      drawing: {
        ...DRAWING.drawing,
        images: { ['a'.repeat(64)]: { mimeType: 'image/png', contentBase64: 'iVBORw0KGgo=' } },
      },
    };
    mockApi(routes({ [`${COMMANDS}layout.preview`]: () => ok(withImage) }));
    const { unmount } = renderApp('/settings/layouts/l-1');
    await waitFor(() => expect(screen.getByTestId('viewer-stub')).toHaveTextContent('drawn:2'));
    expect(close).not.toHaveBeenCalled();
    unmount();
    expect(close).toHaveBeenCalledTimes(1);
  });
});
