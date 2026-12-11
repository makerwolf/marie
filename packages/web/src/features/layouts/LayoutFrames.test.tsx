import { fireEvent, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { renderIn } from '../../test/render';
import { LayoutFrames, type FramesProps } from './LayoutFrames';
import type { Layout, PageFrame, Working } from './model';

// jsdom has no PointerEvent; a mouse event with the same fields is enough for the coordinates and the modifier.
beforeAll(() => {
  if (typeof globalThis.PointerEvent === 'undefined') {
    class PointerEventPolyfill extends MouseEvent {
      readonly pointerId: number;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
      }
    }
    globalThis.PointerEvent = PointerEventPolyfill as unknown as typeof PointerEvent;
  }
});

const LAYOUT: Layout = {
  schemaVersion: 1,
  page: { marginMm: 20 },
  type: { baseFont: 'inter', baseSizePt: 9, accentColor: '#111111' },
  letterhead: { logo: { place: 'left', widthMm: 60, heightMm: 20 }, contact: { visible: true, place: 'right' } },
  addressField: { form: 'B', window: 'left', returnAddressLine: true, foldMarks: true },
  table: { columns: ['position', 'description', 'quantity', 'unit', 'unitPrice', 'vatRate', 'amount'] },
  payment: { scanToPayPlace: 'right' },
  footer: { columns: [[{ field: 'name' }], [{ field: 'phone' }], [{ field: 'vatId' }]], onEveryPage: true, pageNumbers: true },
  followingPages: { logo: false },
};
const WORKING: Working = { layout: LAYOUT, logoFileId: null };
const OPTIONS = {
  fonts: [],
  ranges: {
    marginMm: { min: 10, max: 30 },
    baseSizePt: { min: 8, max: 11 },
    logoWidthMm: { min: 10, max: 100 },
    logoHeightMm: { min: 5, max: 30 },
    logoHeightFormAMaxMm: 12,
    footerColumns: { min: 1, max: 4 },
    footerItemsPerColumnMax: 8,
    footerTextLength: { min: 1, max: 200 },
    minAccentContrast: 4.5,
  },
  lockedTableColumns: [],
  optionalTableColumns: [],
  footerFields: [],
  samples: [],
  requiredSellerStatements: [],
} as unknown as FramesProps['options'];
// An A4 page shown at 2 px per mm.
const FRAMES: PageFrame[] = [
  { element: 'logo', kind: 'logo', page: 1, xMm: 20, yMm: 10, widthMm: 60, heightMm: 20 },
  { element: 'contact', page: 1, xMm: 130, yMm: 10, widthMm: 60, heightMm: 25 },
  { element: 'returnAddress', page: 1, xMm: 20, yMm: 45, widthMm: 80, heightMm: 4 },
  { element: 'addressField', page: 1, xMm: 20, yMm: 50, widthMm: 80, heightMm: 30 },
  { element: 'paymentCode', page: 1, xMm: 130, yMm: 200, widthMm: 40, heightMm: 40 },
  { element: 'footerColumn', index: 0, page: 1, xMm: 20, yMm: 270, widthMm: 50, heightMm: 15 },
  { element: 'footerColumn', index: 1, page: 1, xMm: 80, yMm: 270, widthMm: 50, heightMm: 15 },
  { element: 'footerColumn', index: 2, page: 1, xMm: 140, yMm: 270, widthMm: 50, heightMm: 15 },
  { element: 'footerColumn', index: 0, page: 2, xMm: 20, yMm: 270, widthMm: 50, heightMm: 15 },
];

function setup(extra: Partial<FramesProps> = {}) {
  const onChange = vi.fn();
  const onJump = vi.fn();
  renderIn(
    <div style={{ position: 'relative' }}>
      <LayoutFrames page={1} width={420} height={594} frames={FRAMES} pageMm={{ width: 210, height: 297 }} working={WORKING} options={OPTIONS} disabled={false} onChange={onChange} onJump={onJump} {...extra} />
    </div>,
  );
  return { onChange, onJump };
}

const drag = (element: HTMLElement, from: { x: number; y: number }, to: { x: number; y: number }, extra: { shiftKey?: boolean } = {}): void => {
  fireEvent.pointerDown(element, { clientX: from.x, clientY: from.y, button: 0, pointerId: 1 });
  fireEvent.pointerMove(window, { clientX: (from.x + to.x) / 2, clientY: (from.y + to.y) / 2, ...extra });
  fireEvent.pointerMove(window, { clientX: to.x, clientY: to.y, ...extra });
};
const release = (): void => {
  fireEvent.pointerUp(window);
};

describe('frames over the page', () => {
  it('shows the frames of the shown page, each as a button that names the element', () => {
    setup();
    expect(screen.getByRole('button', { name: 'Logo: zu den Einstellungen springen' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Fußzeile, Spalte 2: zu den Einstellungen springen' })).toBeInTheDocument();
    // The second page has its own footer column frame only on that page.
    expect(screen.getAllByTestId('frame-footerColumn-0')).toHaveLength(1);
  });

  it('places a frame from the millimetres and the shown size of the page', () => {
    setup();
    const wrapper = screen.getByTestId('frame-logo').parentElement as HTMLElement;
    expect([wrapper.style.left, wrapper.style.top, wrapper.style.width, wrapper.style.height]).toEqual(['40px', '20px', '120px', '40px']);
  });

  it('follows a resize of the page: the same millimetres at a new size', () => {
    setup({ width: 210, height: 297 });
    const wrapper = screen.getByTestId('frame-logo').parentElement as HTMLElement;
    expect([wrapper.style.left, wrapper.style.width]).toEqual(['20px', '60px']);
  });

  it('makes a frame that is too small for a keyboard target a mark for the pointer only (the panel has the fields)', () => {
    setup();
    const small = screen.getByTestId('frame-returnAddress');
    expect(small.tagName).toBe('DIV');
    expect(small).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByTestId('frame-logo').tagName).toBe('BUTTON');
  });

  it('jumps to the group of the element on a click', () => {
    const { onJump } = setup();
    fireEvent.click(screen.getByTestId('frame-logo'));
    fireEvent.click(screen.getByTestId('frame-paymentCode'));
    fireEvent.click(screen.getByTestId('frame-footerColumn-1'));
    expect(onJump.mock.calls.map((call) => call[0])).toEqual(['layout-g-letterhead', 'layout-g-payment', 'layout-g-footer']);
  });
});

describe('dragging', () => {
  it('moves the logo to the nearest place on release: one change, and not a click', () => {
    const { onChange, onJump } = setup();
    const logo = screen.getByTestId('frame-logo');
    drag(logo, { x: 100, y: 40 }, { x: 320, y: 60 });
    // While dragging: the allowed places are shown, the nearest is highlighted, an outline follows.
    expect(screen.getAllByTestId('layout-zone')).toHaveLength(3);
    expect(screen.getAllByTestId('layout-zone').map((zone) => zone.getAttribute('data-active'))).toEqual([null, null, 'true']);
    expect(screen.getByTestId('layout-ghost')).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
    release();
    fireEvent.click(logo);
    expect(onChange).toHaveBeenCalledTimes(1);
    const [next, live] = onChange.mock.calls[0] as [Working, boolean];
    expect(next.layout.letterhead.logo.place).toBe('right');
    expect(live).toBe(false);
    expect(screen.queryByTestId('layout-ghost')).toBeNull();
    expect(onJump).not.toHaveBeenCalled();
  });

  it('keeps the place when the drop is nearest to it', () => {
    const { onChange } = setup();
    drag(screen.getByTestId('frame-logo'), { x: 100, y: 40 }, { x: 110, y: 40 });
    release();
    // Not even a click's worth of move: nothing changes.
    expect(onChange).not.toHaveBeenCalled();
    drag(screen.getByTestId('frame-logo'), { x: 100, y: 40 }, { x: 140, y: 40 });
    release();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('moves the contact block and the payment code to the other side only', () => {
    const { onChange } = setup();
    drag(screen.getByTestId('frame-contact'), { x: 300, y: 40 }, { x: 60, y: 40 });
    expect(screen.getAllByTestId('layout-zone')).toHaveLength(2);
    release();
    drag(screen.getByTestId('frame-paymentCode'), { x: 300, y: 420 }, { x: 40, y: 420 });
    release();
    const [contact] = onChange.mock.calls[0] as [Working];
    const [payment] = onChange.mock.calls[1] as [Working];
    expect(contact.layout.letterhead.contact.place).toBe('left');
    expect(payment.layout.payment.scanToPayPlace).toBe('left');
  });

  it('reorders the footer columns', () => {
    const { onChange } = setup();
    // The first column (centre 45 mm) dragged to 105 mm: behind the second one.
    drag(screen.getByTestId('frame-footerColumn-0'), { x: 90, y: 550 }, { x: 250, y: 550 });
    expect(screen.getAllByTestId('layout-zone').map((zone) => zone.getAttribute('data-active'))).toEqual([null, 'true', null]);
    release();
    const [next] = onChange.mock.calls[0] as [Working];
    expect(next.layout.footer.columns).toEqual([[{ field: 'phone' }], [{ field: 'name' }], [{ field: 'vatId' }]]);
  });

  it('cancels with Escape: no change, and the pointer up that follows does nothing', () => {
    const { onChange } = setup();
    drag(screen.getByTestId('frame-logo'), { x: 100, y: 40 }, { x: 320, y: 60 });
    expect(screen.getByTestId('layout-ghost')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('layout-ghost')).toBeNull();
    release();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('locks the address field and the return address: a lock mark, the sentence, no dragging', () => {
    const { onChange, onJump } = setup();
    expect(screen.getAllByTestId('frame-lock')).toHaveLength(2);
    expect(screen.getByTestId('frame-addressField')).toHaveAttribute('title', expect.stringContaining('Die Lage folgt dem Fenster des Kuverts'));
    drag(screen.getByTestId('frame-addressField'), { x: 100, y: 160 }, { x: 300, y: 160 });
    expect(screen.queryByTestId('layout-ghost')).toBeNull();
    release();
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('frame-addressField'));
    expect(onJump).toHaveBeenCalledWith('layout-g-address');
  });

  it('does not drag a layout that cannot be changed, but still jumps', () => {
    const { onChange, onJump } = setup({ disabled: true });
    expect(screen.queryByTestId('frame-logo-resize')).toBeNull();
    drag(screen.getByTestId('frame-logo'), { x: 100, y: 40 }, { x: 320, y: 60 });
    expect(screen.queryByTestId('layout-ghost')).toBeNull();
    release();
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('frame-logo'));
    expect(onJump).toHaveBeenCalledOnce();
  });
});

describe('resizing the logo', () => {
  it('keeps the aspect ratio and clamps to the ranges; the change is made on release', () => {
    const { onChange } = setup();
    // 20 mm wider at 2 px per mm: 40 px.
    drag(screen.getByTestId('frame-logo-resize'), { x: 160, y: 60 }, { x: 200, y: 60 });
    expect(screen.getByTestId('layout-ghost')).toHaveTextContent('80 × 26.7 mm');
    release();
    const last = onChange.mock.calls.at(-1) as [Working, boolean];
    expect(last[1]).toBe(false);
    expect(last[0].layout.letterhead.logo).toMatchObject({ widthMm: 80, heightMm: 26.7 });
    // The place is not touched by a resize.
    expect(last[0].layout.letterhead.logo.place).toBe('left');
  });

  it('with Shift each side changes alone', () => {
    const { onChange } = setup();
    drag(screen.getByTestId('frame-logo-resize'), { x: 160, y: 60 }, { x: 200, y: 50 }, { shiftKey: true });
    release();
    const last = onChange.mock.calls.at(-1) as [Working, boolean];
    expect(last[0].layout.letterhead.logo).toMatchObject({ widthMm: 80, heightMm: 15 });
  });

  it('follows the pointer while it goes (throttled) and takes the working copy back on Escape', () => {
    vi.useFakeTimers();
    try {
      const { onChange } = setup();
      drag(screen.getByTestId('frame-logo-resize'), { x: 160, y: 60 }, { x: 200, y: 60 });
      vi.advanceTimersByTime(200);
      expect(onChange.mock.calls.some((call) => call[1] === true)).toBe(true);
      fireEvent.keyDown(window, { key: 'Escape' });
      const last = onChange.mock.calls.at(-1) as [Working, boolean];
      expect(last[0]).toBe(WORKING);
      expect(last[1]).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
