import { fireEvent, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { renderIn } from '../../test/render';
import { LayoutFrames, type FramesProps } from './LayoutFrames';
import type { Extra, FreeFrame, Layout, PageFrame, Working } from './model';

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
const WORKING: Working = { layout: LAYOUT, logoFileId: null, letterPaperFileId: null, letterPaperFollowingFileId: null, extraImageFileIds: {} };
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
    freeXMm: { min: 0, max: 210 },
    freeYMm: { min: 0, max: 297 },
    frameWidthMm: { min: 20, max: 190 },
    frameMaxHeightMm: { min: 5, max: 60 },
    guidesMax: 50,
  },
  areas: {
    A: { letterhead: { xMm: 0, yMm: 0, widthMm: 210, heightMm: 27 }, footer: { xMm: 0, yMm: 252, widthMm: 210, heightMm: 45 }, infoBlock: { xMm: 0, yMm: 0, widthMm: 210, heightMm: 160 } },
    B: { letterhead: { xMm: 0, yMm: 0, widthMm: 210, heightMm: 45 }, footer: { xMm: 0, yMm: 252, widthMm: 210, heightMm: 45 }, infoBlock: { xMm: 0, yMm: 0, widthMm: 210, heightMm: 160 } },
  },
  blockSizes: [
    { block: 'infoBlock', standardPt: 9, min: 6, max: 14 },
    { block: 'title', standardPt: 16, min: 9, max: 32 },
  ],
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
  const onSelect = vi.fn();
  renderIn(
    <div style={{ position: 'relative' }}>
      <LayoutFrames page={1} width={420} height={594} frames={FRAMES} pageMm={{ width: 210, height: 297 }} working={WORKING} options={OPTIONS} disabled={false} onChange={onChange} onSelect={onSelect} {...extra} />
    </div>,
  );
  return { onChange, onSelect };
}

const drag = (element: HTMLElement, from: { x: number; y: number }, to: { x: number; y: number }, extra: { shiftKey?: boolean; altKey?: boolean } = {}): void => {
  fireEvent.pointerDown(element, { clientX: from.x, clientY: from.y, button: 0, pointerId: 1, altKey: extra.altKey === true });
  fireEvent.pointerMove(window, { clientX: (from.x + to.x) / 2, clientY: (from.y + to.y) / 2, ...extra });
  fireEvent.pointerMove(window, { clientX: to.x, clientY: to.y, ...extra });
};
const release = (): void => {
  fireEvent.pointerUp(window);
};

describe('frames over the page', () => {
  it('shows the frames of the shown page, each as a button that names the element', () => {
    setup();
    expect(screen.getByRole('button', { name: 'Logo: auswählen und Einstellungen öffnen' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Fußzeile, Spalte 2: auswählen und Einstellungen öffnen' })).toBeInTheDocument();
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

  it('takes the block with the number and the dates to a free position with a plain drag, and resizes it at its corner', () => {
    const info: PageFrame = { element: 'infoBlock', page: 1, xMm: 125, yMm: 51, widthMm: 65, heightMm: 40 };
    const { onChange, onSelect } = setup({ frames: [...FRAMES, info] });
    drag(screen.getByTestId('frame-infoBlock'), { x: 300, y: 150 }, { x: 300, y: 170 });
    release();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]?.[0].layout.infoBlock).toEqual({ free: { anchor: 'right', xMm: 20, yMm: 61, widthMm: 65, maxHeightMm: 40.5 } });
    const corner = screen.getByTestId('frame-infoBlock').parentElement!.querySelector('[data-testid="frame-free-resize-se"]') as HTMLElement;
    drag(corner, { x: 380, y: 182 }, { x: 380, y: 142 });
    release();
    expect(onChange.mock.calls.at(-1)?.[0].layout.infoBlock.free).toMatchObject({ yMm: 51, widthMm: 65, maxHeightMm: 20.5 });
    // The start of a drag selects (without moving the focus); no click came.
    expect(onSelect.mock.calls.every((call) => call[1] === false)).toBe(true);
  });

  it('selects the element at the start of a drag, without the focus', () => {
    const { onSelect } = setup();
    fireEvent.pointerDown(screen.getByTestId('frame-logo'), { clientX: 100, clientY: 40, button: 0, pointerId: 1 });
    expect(onSelect).toHaveBeenCalledWith({ element: 'logo' }, false);
    release();
  });

  it('selects the element on a click (with the focus to its section)', () => {
    const { onSelect } = setup();
    fireEvent.click(screen.getByTestId('frame-logo'));
    fireEvent.click(screen.getByTestId('frame-paymentCode'));
    fireEvent.click(screen.getByTestId('frame-footerColumn-1'));
    expect(onSelect.mock.calls).toEqual([
      [{ element: 'logo' }, true],
      [{ element: 'paymentCode' }, true],
      [{ element: 'footerColumn', index: 1 }, true],
    ]);
  });
});

describe('the selection', () => {
  it('marks the selected frame, and only the chosen column of the footer', () => {
    setup({ selection: { section: 'footer', frame: { element: 'footerColumn', index: 1 } } });
    const marked = document.querySelectorAll('[data-selected="true"]');
    expect([...marked].map((node) => node.getAttribute('data-index'))).toEqual(['1']);
    expect(screen.getByTestId('frame-footerColumn-1')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('frame-footerColumn-0')).not.toHaveAttribute('aria-current');
  });

  it('marks every frame of a section that was opened by its heading', () => {
    setup({ selection: { section: 'address' } });
    expect([...document.querySelectorAll('[data-selected="true"]')].map((node) => node.getAttribute('data-element'))).toEqual(['returnAddress', 'addressField']);
  });

  it('marks nothing without a selection', () => {
    setup();
    expect(document.querySelector('[data-selected="true"]')).toBeNull();
  });
});

describe('dragging', () => {
  it('moves the logo to the nearest place on release: one change, and not a click', () => {
    const { onChange, onSelect } = setup();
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
    expect(onSelect.mock.calls).toEqual([[{ element: 'logo' }, false]]);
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
    const { onChange, onSelect } = setup();
    expect(screen.getAllByTestId('frame-lock')).toHaveLength(2);
    expect(screen.getByTestId('frame-addressField')).toHaveAttribute('title', expect.stringContaining('Die Lage folgt dem Fenster des Kuverts'));
    drag(screen.getByTestId('frame-addressField'), { x: 100, y: 160 }, { x: 300, y: 160 });
    expect(screen.queryByTestId('layout-ghost')).toBeNull();
    release();
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('frame-addressField'));
    expect(onSelect).toHaveBeenCalledWith({ element: 'addressField' }, true);
  });

  it('does not drag a layout that cannot be changed, but still selects', () => {
    const { onChange, onSelect } = setup({ disabled: true });
    expect(screen.queryByTestId('frame-logo-resize-se')).toBeNull();
    drag(screen.getByTestId('frame-logo'), { x: 100, y: 40 }, { x: 320, y: 60 });
    expect(screen.queryByTestId('layout-ghost')).toBeNull();
    release();
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('frame-logo'));
    expect(onSelect).toHaveBeenCalledOnce();
  });
});

describe('resizing the logo', () => {
  it('keeps the aspect ratio and clamps to the ranges; the change is made on release', () => {
    const { onChange } = setup();
    // 20 mm wider at 2 px per mm: 40 px.
    drag(screen.getByTestId('frame-logo-resize-se'), { x: 160, y: 60 }, { x: 200, y: 60 });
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
    drag(screen.getByTestId('frame-logo-resize-se'), { x: 160, y: 60 }, { x: 200, y: 50 }, { shiftKey: true });
    release();
    const last = onChange.mock.calls.at(-1) as [Working, boolean];
    expect(last[0].layout.letterhead.logo).toMatchObject({ widthMm: 80, heightMm: 15 });
  });

  it('follows the pointer while it goes (throttled) and takes the working copy back on Escape', () => {
    vi.useFakeTimers();
    try {
      const { onChange } = setup();
      drag(screen.getByTestId('frame-logo-resize-se'), { x: 160, y: 60 }, { x: 200, y: 60 });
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

describe('handles at all four corners', () => {
  it('has four handles on a logo, on a free frame and on the block with the dates; none on a placed contact block', () => {
    setup({ frames: [...FRAMES, { element: 'infoBlock', page: 1, xMm: 125, yMm: 51, widthMm: 65, heightMm: 40 }] });
    for (const corner of ['nw', 'ne', 'sw', 'se']) {
      expect(screen.getByTestId(`frame-logo-resize-${corner}`)).toBeInTheDocument();
      expect(screen.getByTestId(`frame-free-resize-${corner}`)).toBeInTheDocument();
    }
    expect(screen.getAllByTestId(/^frame-free-resize-se$/u)).toHaveLength(1);
  });

  it('keeps a placed logo placed with its natural corner: left with se, right with sw, in the middle with both', () => {
    const place = (at: 'left' | 'center' | 'right') => withLayout((layout) => ({ ...layout, letterhead: { ...layout.letterhead, logo: { ...layout.letterhead.logo, place: at } } }));
    const left = setup({ working: place('left') });
    drag(screen.getByTestId('frame-logo-resize-se'), { x: 160, y: 60 }, { x: 200, y: 60 });
    release();
    expect(lastOf(left.onChange)[0].layout.letterhead.logo).toEqual({ place: 'left', widthMm: 80, heightMm: 26.7 });
    document.body.innerHTML = '';
    const right = setup({ working: place('right') });
    // The bottom left corner follows the pointer: 20 mm to the left widens, the right edge stays.
    drag(screen.getByTestId('frame-logo-resize-sw'), { x: 40, y: 60 }, { x: 0, y: 60 });
    expect(screen.getByTestId('layout-ghost').style.left).toBe('0px');
    release();
    expect(lastOf(right.onChange)[0].layout.letterhead.logo).toEqual({ place: 'right', widthMm: 80, heightMm: 26.7 });
    document.body.innerHTML = '';
    const middle = setup({ working: place('center') });
    // Both sides grow: the pointer's 10 mm count twice.
    drag(screen.getByTestId('frame-logo-resize-se'), { x: 160, y: 60 }, { x: 180, y: 60 });
    release();
    expect(lastOf(middle.onChange)[0].layout.letterhead.logo).toMatchObject({ place: 'center', widthMm: 80 });
  });

  it('makes a placed logo free when another corner is dragged, the opposite corner staying where it is drawn', () => {
    const { onChange } = setup();
    // The logo is drawn at 20 mm, 10 mm, 60 × 20 mm: the top left corner is dragged 10 mm up and left.
    drag(screen.getByTestId('frame-logo-resize-nw'), { x: 40, y: 20 }, { x: 20, y: 10 });
    expect(screen.getByTestId('layout-ghost')).toHaveTextContent('75 × 25 mm');
    release();
    const logo = lastOf(onChange)[0].layout.letterhead.logo;
    // The aspect ratio stays and the larger change (5 of 20 mm of height) leads; the bottom right corner stays at 80 mm, 30 mm.
    expect(logo).toMatchObject({ place: 'left', widthMm: 75, heightMm: 25, free: { anchor: 'left', xMm: 5, yMm: 5 } });
  });

  it('changes the point of a free logo when its top left corner is dragged, keeping the anchor', () => {
    const { onChange } = setup({ working: freeLogo('right', 130, 10) });
    // Anchored right: the box stands at x 20..80. A drag of the top left corner by 10 mm to the left widens it.
    drag(screen.getByTestId('frame-logo-resize-nw'), { x: 40, y: 20 }, { x: 20, y: 20 }, { shiftKey: true });
    release();
    expect(lastOf(onChange)[0].layout.letterhead.logo).toMatchObject({ widthMm: 70, heightMm: 20, free: { anchor: 'right', xMm: 130, yMm: 10 } });
  });

  it('resizes a free frame at the top left corner: point and size change, the bottom right corner stays', () => {
    const { onChange } = setup({ working: withLayout((layout) => ({ ...layout, letterhead: { ...layout.letterhead, contact: { ...layout.letterhead.contact, free: { anchor: 'left', xMm: 130, yMm: 10, widthMm: 60, maxHeightMm: 25 } } } })) });
    drag(screen.getByTestId('frame-free-resize-nw'), { x: 260, y: 20 }, { x: 240, y: 24 });
    expect(screen.getByTestId('layout-ghost')).toHaveTextContent('70 × 23 mm');
    release();
    expect(lastOf(onChange)[0].layout.letterhead.contact.free).toEqual({ anchor: 'left', xMm: 120, yMm: 12, widthMm: 70, maxHeightMm: 23 });
  });

  it('shows the handles from the frame being hovered, selected or dragged only (they are in the document all the time)', () => {
    setup();
    expect(screen.getByTestId('frame-logo-resize-nw').className).toContain('handle');
  });
});

describe('the live state of a resize', () => {
  it('ends with a change of live=false also when the pointer moved less than a click', () => {
    vi.useFakeTimers();
    try {
      const { onChange } = setup();
      const handle = screen.getByTestId('frame-logo-resize-se');
      fireEvent.pointerDown(handle, { clientX: 160, clientY: 60, button: 0, pointerId: 1 });
      fireEvent.pointerMove(window, { clientX: 162, clientY: 60 });
      vi.advanceTimersByTime(200);
      expect(onChange.mock.calls.some((call) => call[1] === true)).toBe(true);
      fireEvent.pointerUp(window);
      expect(lastOf(onChange)[1]).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

const withLayout = (change: (layout: Layout) => Layout): Working => ({ layout: change(LAYOUT), logoFileId: null, letterPaperFileId: null, letterPaperFollowingFileId: null, extraImageFileIds: {} });
const freeLogo = (anchor: 'left' | 'right', xMm: number, yMm: number): Working => withLayout((layout) => ({ ...layout, letterhead: { ...layout.letterhead, logo: { ...layout.letterhead.logo, free: { anchor, xMm, yMm } } } }));
const FREE_CONTACT: FreeFrame = { anchor: 'right', xMm: 20, yMm: 10, widthMm: 60, maxHeightMm: 25 };
const lastOf = (onChange: ReturnType<typeof vi.fn>): [Working, boolean] => onChange.mock.calls.at(-1) as [Working, boolean];

describe('free positions', () => {
  it('drags a free logo anywhere in the letterhead: x and y relative to its anchor, in half millimetres', () => {
    const { onChange } = setup({ working: freeLogo('left', 20, 10) });
    // 2 px per mm: 41 px right is 20.5 mm, 11 px down is 5.5 mm.
    drag(screen.getByTestId('frame-logo'), { x: 100, y: 40 }, { x: 141, y: 51 });
    expect(screen.getByTestId('layout-ghost')).toBeInTheDocument();
    // The area is shown while dragging, no places.
    expect(screen.getAllByTestId('layout-zone')).toHaveLength(1);
    release();
    const [next, live] = lastOf(onChange);
    expect(live).toBe(false);
    expect(next.layout.letterhead.logo.free).toEqual({ anchor: 'left', xMm: 40.5, yMm: 15.5 });
    expect(next.layout.letterhead.logo.place).toBe('left');
  });

  it('measures from the right edge for a right anchor', () => {
    const { onChange } = setup({ working: freeLogo('right', 20, 10) });
    drag(screen.getByTestId('frame-logo'), { x: 100, y: 40 }, { x: 120, y: 40 });
    release();
    expect(lastOf(onChange)[0].layout.letterhead.logo.free).toEqual({ anchor: 'right', xMm: 10, yMm: 10 });
  });

  it('clamps the outline and the result to the area', () => {
    const { onChange } = setup({ working: freeLogo('left', 20, 10) });
    drag(screen.getByTestId('frame-logo'), { x: 100, y: 40 }, { x: 5000, y: 5000 });
    release();
    // The letterhead of form B is 45 mm high and the logo 20 mm: y at most 25; 60 mm wide on 210 mm: x at most 150.
    expect(lastOf(onChange)[0].layout.letterhead.logo.free).toEqual({ anchor: 'left', xMm: 150, yMm: 25 });
  });

  it('changes nothing for a free element that was not moved', () => {
    const { onChange } = setup({ working: freeLogo('left', 20, 10) });
    drag(screen.getByTestId('frame-logo'), { x: 100, y: 40 }, { x: 100, y: 40 });
    release();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('leaves a placed logo at its places without Alt, and frees it where it is dropped with Alt', () => {
    const { onChange } = setup();
    drag(screen.getByTestId('frame-logo'), { x: 100, y: 40 }, { x: 140, y: 50 });
    release();
    expect(onChange).not.toHaveBeenCalled();
    drag(screen.getByTestId('frame-logo'), { x: 100, y: 40 }, { x: 140, y: 50 }, { altKey: true });
    expect(screen.getAllByTestId('layout-zone')).toHaveLength(1);
    release();
    // Moved by 20 mm and 5 mm from the drawn frame (x 20, y 10).
    expect(lastOf(onChange)[0].layout.letterhead.logo.free).toEqual({ anchor: 'left', xMm: 40, yMm: 15 });
  });

  it('frees a placed contact block with the width and height it was drawn with, anchored at the side it is nearer to', () => {
    const { onChange } = setup();
    drag(screen.getByTestId('frame-contact'), { x: 300, y: 40 }, { x: 280, y: 40 }, { altKey: true });
    release();
    expect(lastOf(onChange)[0].layout.letterhead.contact.free).toEqual({ anchor: 'right', xMm: 30, yMm: 10, widthMm: 60, maxHeightMm: 25 });
  });

  it('moves a free footer column and keeps one frame per column', () => {
    const { onChange } = setup();
    drag(screen.getByTestId('frame-footerColumn-1'), { x: 200, y: 550 }, { x: 200, y: 530 }, { altKey: true });
    release();
    const footer = lastOf(onChange)[0].layout.footer;
    // The column's centre lies on the middle of the page: that counts as the right half.
    expect(footer.columnFrames).toEqual([null, { anchor: 'right', xMm: 80, yMm: 260, widthMm: 50, maxHeightMm: 15 }, null]);
    expect(footer.columns).toHaveLength(3);
  });

  it('moves a free element with the arrow keys by 0.5 mm, with Shift by 5 mm, and Tab is not caught', () => {
    const { onChange, onSelect } = setup({ working: freeLogo('left', 20, 10) });
    const logo = screen.getByTestId('frame-logo');
    fireEvent.keyDown(logo, { key: 'ArrowRight' });
    expect(lastOf(onChange)[0].layout.letterhead.logo.free).toEqual({ anchor: 'left', xMm: 20.5, yMm: 10 });
    fireEvent.keyDown(logo, { key: 'ArrowDown', shiftKey: true });
    expect(lastOf(onChange)[0].layout.letterhead.logo.free).toEqual({ anchor: 'left', xMm: 20, yMm: 15 });
    const before = onChange.mock.calls.length;
    expect(fireEvent.keyDown(logo, { key: 'Tab' })).toBe(true);
    expect(onChange.mock.calls.length).toBe(before);
    // A click (Enter on a button) still jumps to the settings.
    fireEvent.click(logo);
    expect(onSelect).toHaveBeenCalledWith({ element: 'logo' }, true);
  });

  it('keeps a small frame of a free element a keyboard target of at least 24 px, a placed one a mark for the pointer only', () => {
    const thin = FRAMES.map((frame) => (frame.element === 'logo' ? { ...frame, kind: 'name' as const, heightMm: 4 } : frame));
    setup({ working: freeLogo('left', 20, 10), frames: thin });
    const logo = screen.getByTestId('frame-logo');
    expect(logo.tagName).toBe('BUTTON');
    expect(logo).toHaveStyle({ minHeight: '24px', minWidth: '24px' });
    fireEvent.keyDown(logo, { key: 'ArrowLeft' });
  });

  it('does not move a placed element with the arrow keys', () => {
    const { onChange } = setup();
    fireEvent.keyDown(screen.getByTestId('frame-logo'), { key: 'ArrowRight' });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('resizes a free contact block at its bottom left corner: width and largest height, the right edge stays', () => {
    const { onChange } = setup({ working: withLayout((layout) => ({ ...layout, letterhead: { ...layout.letterhead, contact: { ...layout.letterhead.contact, free: FREE_CONTACT } } })) });
    // A right anchor: the bottom left corner follows the pointer, the right edge stays: a move to the left widens.
    drag(screen.getByTestId('frame-free-resize-sw'), { x: 260, y: 70 }, { x: 240, y: 74 });
    expect(screen.getByTestId('layout-ghost')).toHaveTextContent('70 × 27 mm');
    release();
    expect(lastOf(onChange)[0].layout.letterhead.contact.free).toEqual({ anchor: 'right', xMm: 20, yMm: 10, widthMm: 70, maxHeightMm: 27 });
  });

  it('offers no resize handle for an element with its place, and none when it cannot be changed', () => {
    setup();
    expect(screen.queryByTestId('frame-free-resize-se')).toBeNull();
  });

  it('marks a frame whose text was cut off', () => {
    setup({ frames: FRAMES.map((frame) => (frame.element === 'contact' ? { ...frame, overflow: true } : frame)) });
    expect(screen.getByTestId('frame-overflow')).toHaveTextContent('Text abgeschnitten');
    expect(screen.getByRole('button', { name: /Kontaktblock.*Text abgeschnitten/u })).toBeInTheDocument();
  });

  it('carries the frames of the footer columns along when a column is reordered', () => {
    const frame: FreeFrame = { anchor: 'left', xMm: 80, yMm: 260, widthMm: 50, maxHeightMm: 15 };
    const working = withLayout((layout) => ({ ...layout, footer: { ...layout.footer, columnFrames: [null, frame, null] } }));
    const { onChange } = setup({ working });
    drag(screen.getByTestId('frame-footerColumn-0'), { x: 90, y: 550 }, { x: 390, y: 550 });
    release();
    const footer = lastOf(onChange)[0].layout.footer;
    expect(footer.columns[2]).toEqual([{ field: 'name' }]);
    expect(footer.columnFrames).toEqual([frame, null, null]);
  });
});

describe('further elements (extras)', () => {
  const slogan: Extra = { id: 'e1', area: 'letterhead', kind: 'text', anchor: 'left', xMm: 90, yMm: 8, widthMm: 30, maxHeightMm: 12, text: 'Hallo' };
  const seal: Extra = { id: 'e2', area: 'bodyEnd', kind: 'image', place: 'right', widthMm: 40, maxHeightMm: 25, spaceAboveMm: 6 };
  const withExtras = (...extras: Extra[]): Working => ({ ...WORKING, layout: { ...LAYOUT, extras } });
  const extraFrames: PageFrame[] = [
    ...FRAMES,
    { element: 'extra', id: 'e1', kind: 'text', page: 1, xMm: 90, yMm: 8, widthMm: 30, heightMm: 12 },
    { element: 'extra', id: 'e2', kind: 'image', page: 1, xMm: 150, yMm: 150, widthMm: 40, heightMm: 25 },
  ];

  it('shows a frame per extra, named by its number, and a click selects it', () => {
    const { onSelect } = setup({ frames: extraFrames, working: withExtras(slogan, seal) });
    fireEvent.click(screen.getByRole('button', { name: 'Zusätzliches Element 1: auswählen und Einstellungen öffnen' }));
    expect(onSelect).toHaveBeenLastCalledWith({ element: 'extra', id: 'e1' }, true);
    fireEvent.click(screen.getByTestId('frame-extra-e2'));
    expect(onSelect).toHaveBeenLastCalledWith({ element: 'extra', id: 'e2' }, true);
  });

  it('drags a letterhead extra like a free element, inside its area, relative to its anchor', () => {
    const { onChange } = setup({ frames: extraFrames, working: withExtras(slogan, seal) });
    // 2 px per mm: 41 px right is 20.5 mm, 11 px down is 5.5 mm.
    drag(screen.getByTestId('frame-extra-e1'), { x: 200, y: 30 }, { x: 241, y: 41 });
    expect(screen.getAllByTestId('layout-zone')).toHaveLength(1);
    release();
    const next = lastOf(onChange)[0].layout.extras;
    expect(next?.[0]).toMatchObject({ id: 'e1', anchor: 'left', xMm: 110.5, yMm: 13.5, widthMm: 30, maxHeightMm: 12 });
    expect(next?.[1]).toEqual(seal);
  });

  it('keeps a dragged extra inside the letterhead area', () => {
    const { onChange } = setup({ frames: extraFrames, working: withExtras(slogan) });
    drag(screen.getByTestId('frame-extra-e1'), { x: 200, y: 30 }, { x: 5000, y: 5000 });
    release();
    // 45 mm high letterhead, 12 mm frame: y at most 33; 210 mm wide, 30 mm frame: x at most 180.
    expect(lastOf(onChange)[0].layout.extras?.[0]).toMatchObject({ xMm: 180, yMm: 33 });
  });

  it('resizes a letterhead extra at its corner and moves it with the arrow keys', () => {
    const { onChange } = setup({ frames: extraFrames, working: withExtras(slogan) });
    const handle = screen.getByTestId('frame-free-resize-se');
    drag(handle, { x: 240, y: 40 }, { x: 260, y: 50 });
    release();
    expect(lastOf(onChange)[0].layout.extras?.[0]).toMatchObject({ widthMm: 40, maxHeightMm: 17 });
    const button = screen.getByTestId('frame-extra-e1');
    button.focus();
    fireEvent.keyDown(button, { key: 'ArrowRight' });
    expect(lastOf(onChange)[0].layout.extras?.[0]).toMatchObject({ xMm: 90.5 });
  });

  it('does not drag an extra at the end of the body', () => {
    const { onChange, onSelect } = setup({ frames: extraFrames, working: withExtras(seal) });
    drag(screen.getByTestId('frame-extra-e2'), { x: 300, y: 300 }, { x: 340, y: 330 });
    release();
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByTestId('frame-free-resize-se')).not.toBeInTheDocument();
    // a plain click still jumps
    fireEvent.click(screen.getByTestId('frame-extra-e2'));
    expect(onSelect).toHaveBeenCalledWith({ element: 'extra', id: 'e2' }, true);
  });
});

describe('rulers and guides', () => {
  // The frames sit in a box at (0, 0), so a client position is a position on the page (2 px per mm).
  beforeAll(() => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 420, bottom: 594, width: 420, height: 594, x: 0, y: 0, toJSON: () => ({}) });
  });
  const withGuides = (...guides: { axis: 'vertical' | 'horizontal'; atMm: number }[]): Working => withLayout((layout) => ({ ...layout, guides }));
  const V = (atMm: number) => ({ axis: 'vertical' as const, atMm });
  const H = (atMm: number) => ({ axis: 'horizontal' as const, atMm });
  const guidesOfLast = (onChange: ReturnType<typeof vi.fn>) => lastOf(onChange)[0].layout.guides;
  const pull = (from: HTMLElement, to: { x: number; y: number }, start = { x: 100, y: -8 }): void => {
    fireEvent.pointerDown(from, { clientX: start.x, clientY: start.y, button: 0, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: (start.x + to.x) / 2, clientY: (start.y + to.y) / 2 });
    fireEvent.pointerMove(window, { clientX: to.x, clientY: to.y });
  };

  it('shows a ruler along the top and the left edge, and takes them away with the page', () => {
    setup();
    expect(screen.getByTestId('ruler-top')).toBeInTheDocument();
    expect(screen.getByTestId('ruler-left')).toBeInTheDocument();
    expect(screen.getByTestId('ruler-top').style.top).toBe('-16px');
    expect(screen.getByTestId('ruler-left').style.left).toBe('-16px');
  });

  it('makes a horizontal guide when the top ruler is dragged down, with a label of its place', () => {
    const { onChange } = setup();
    pull(screen.getByTestId('ruler-top'), { x: 100, y: 207 });
    expect(screen.getByTestId('guide-label')).toHaveTextContent('103,5 mm');
    expect(onChange).not.toHaveBeenCalled();
    release();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(guidesOfLast(onChange)).toEqual([H(103.5)]);
    expect(lastOf(onChange)[1]).toBe(false);
  });

  it('makes a vertical guide from the left ruler, and chooses it', () => {
    const onSelectGuide = vi.fn();
    const { onChange } = setup({ onSelectGuide, working: withGuides(V(30)) });
    pull(screen.getByTestId('ruler-left'), { x: 150, y: 200 }, { x: -8, y: 200 });
    release();
    expect(guidesOfLast(onChange)).toEqual([V(30), V(75)]);
    expect(onSelectGuide).toHaveBeenLastCalledWith(1, false);
  });

  it('makes nothing when the ruler is released outside the page or on the ruler, or when Escape is pressed', () => {
    const { onChange } = setup();
    pull(screen.getByTestId('ruler-top'), { x: 100, y: -4 });
    release();
    pull(screen.getByTestId('ruler-top'), { x: 100, y: 700 });
    release();
    pull(screen.getByTestId('ruler-top'), { x: 100, y: 200 });
    fireEvent.keyDown(window, { key: 'Escape' });
    release();
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByTestId('guide-drag')).not.toBeInTheDocument();
  });

  it('puts a guide at the place of a double click on a ruler: a vertical one from the top ruler, a horizontal one from the left', () => {
    const { onChange } = setup();
    fireEvent.doubleClick(screen.getByTestId('ruler-top'), { clientX: 101, clientY: -8 });
    expect(guidesOfLast(onChange)).toEqual([V(50.5)]);
    fireEvent.doubleClick(screen.getByTestId('ruler-left'), { clientX: -8, clientY: 60 });
    expect(guidesOfLast(onChange)).toEqual([H(30)]);
  });

  it('shows the guides over the page, and hides them (rulers stay) when they are not shown', () => {
    const { unmount } = (() => { setup({ working: withGuides(V(30), H(100)) }); return { unmount: () => undefined }; })();
    expect(screen.getByTestId('guide-0').style.left).toBe('59.5px');
    expect(screen.getByTestId('guide-1').style.top).toBe('199.5px');
    unmount();
  });

  it('does not show hidden guides, and the rulers stay', () => {
    setup({ working: withGuides(V(30)), showGuides: false });
    expect(screen.queryByTestId('guide-0')).not.toBeInTheDocument();
    expect(screen.getByTestId('ruler-top')).toBeInTheDocument();
  });

  it('chooses a guide by a click and moves the focus; the choice is the shared selection', () => {
    const onSelectGuide = vi.fn();
    setup({ working: withGuides(V(30)), onSelectGuide, selection: { section: 'guides', guide: 0 } });
    expect(screen.getByTestId('guide-0')).toHaveAttribute('data-selected', 'true');
    fireEvent.pointerDown(screen.getByTestId('guide-hit-0'), { clientX: 60, clientY: 100, button: 0, pointerId: 1 });
    expect(onSelectGuide).toHaveBeenLastCalledWith(0, false);
    release();
    expect(onSelectGuide).toHaveBeenLastCalledWith(0, true);
  });

  it('moves a guide in half millimetres with one change on release, and shows the label while dragging', () => {
    const { onChange } = setup({ working: withGuides(V(30), H(100)) });
    pull(screen.getByTestId('guide-hit-0'), { x: 101, y: 300 }, { x: 60, y: 300 });
    expect(screen.getByTestId('guide-label')).toHaveTextContent('50,5 mm');
    expect(onChange).not.toHaveBeenCalled();
    release();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(guidesOfLast(onChange)).toEqual([V(50.5), H(100)]);
  });

  it('deletes a guide that is dragged off the page or back onto its ruler, and warns while it is off', () => {
    const { onChange } = setup({ working: withGuides(V(30), H(100)) });
    pull(screen.getByTestId('guide-hit-0'), { x: -20, y: 300 }, { x: 60, y: 300 });
    expect(screen.getByTestId('guide-delete-note')).toBeInTheDocument();
    release();
    expect(guidesOfLast(onChange)).toEqual([H(100)]);
    // The horizontal one is pulled back onto the top ruler.
    pull(screen.getByTestId('guide-hit-1'), { x: 100, y: -6 }, { x: 100, y: 200 });
    release();
    expect(guidesOfLast(onChange)).toEqual([V(30)]);
  });

  it('cancels a move with Escape and leaves the guide where it was', () => {
    const { onChange } = setup({ working: withGuides(V(30)) });
    pull(screen.getByTestId('guide-hit-0'), { x: 200, y: 300 }, { x: 60, y: 300 });
    fireEvent.keyDown(window, { key: 'Escape' });
    release();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('deletes the chosen guide with Delete or Backspace, but never from a field', () => {
    const onSelectGuide = vi.fn();
    const { onChange } = setup({ working: withGuides(V(30), H(100)), selection: { section: 'guides', guide: 1 }, onSelectGuide });
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    fireEvent.keyDown(input, { key: 'Delete' });
    fireEvent.keyDown(input, { key: 'Backspace' });
    expect(onChange).not.toHaveBeenCalled();
    input.remove();
    fireEvent.keyDown(document.body, { key: 'Delete' });
    expect(guidesOfLast(onChange)).toEqual([V(30)]);
    expect(onSelectGuide).toHaveBeenLastCalledWith(undefined, false);
    fireEvent.keyDown(document.body, { key: 'Backspace' });
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('moves the chosen guide with the arrow keys, by 0.5 mm and with Shift by 5 mm, along its own direction', () => {
    const { onChange } = setup({ working: withGuides(V(30), H(100)), selection: { section: 'guides', guide: 0 } });
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(guidesOfLast(onChange)).toEqual([V(30.5), H(100)]);
    fireEvent.keyDown(document.body, { key: 'ArrowLeft', shiftKey: true });
    expect(guidesOfLast(onChange)).toEqual([V(25), H(100)]);
    const before = onChange.mock.calls.length;
    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    expect(onChange.mock.calls.length).toBe(before);
  });

  it('shows and does not change anything for a layout that cannot be changed', () => {
    const onSelectGuide = vi.fn();
    const { onChange } = setup({ working: withGuides(V(30)), disabled: true, onSelectGuide, selection: { section: 'guides', guide: 0 } });
    expect(screen.getByTestId('ruler-top')).not.toHaveAttribute('data-editable');
    fireEvent.pointerDown(screen.getByTestId('guide-hit-0'), { clientX: 60, clientY: 100, button: 0, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 200, clientY: 100 });
    release();
    fireEvent.keyDown(document.body, { key: 'Delete' });
    fireEvent.doubleClick(screen.getByTestId('ruler-top'), { clientX: 101, clientY: -8 });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('guide-hit-0'));
    expect(onSelectGuide).toHaveBeenCalledWith(0, true);
  });

  describe('snapping of a guide that is dragged', () => {
    // The contact block stands at 130, 10 mm, 60 × 25 mm: its top left corner is at (260, 20) px, its bottom right corner at (380, 70) px.
    it('takes the corner of a frame when the pointer is near it, and marks it', () => {
      const { onChange } = setup();
      pull(screen.getByTestId('ruler-left'), { x: 268, y: 28 }, { x: -8, y: 28 });
      expect(screen.getByTestId('guide-corner')).toBeInTheDocument();
      expect(screen.getByTestId('guide-label')).toHaveTextContent('130 mm');
      release();
      expect(guidesOfLast(onChange)).toEqual([V(130)]);
    });

    it('takes the y of the corner for a horizontal guide', () => {
      const { onChange } = setup();
      pull(screen.getByTestId('ruler-top'), { x: 372, y: 66 }, { x: 372, y: -8 });
      release();
      expect(guidesOfLast(onChange)).toEqual([H(35)]);
    });

    it('moves freely along the middle of an edge, in half millimetres', () => {
      const { onChange } = setup();
      // The middle of the contact block's top edge: x 160 mm.
      pull(screen.getByTestId('ruler-left'), { x: 321, y: 21 }, { x: -8, y: 21 });
      expect(screen.queryByTestId('guide-corner')).not.toBeInTheDocument();
      release();
      expect(guidesOfLast(onChange)).toEqual([V(160.5)]);
    });

    it('does not snap to a corner in one direction only', () => {
      const { onChange } = setup();
      pull(screen.getByTestId('ruler-left'), { x: 261, y: 50 }, { x: -8, y: 50 });
      release();
      expect(guidesOfLast(onChange)).toEqual([V(130.5)]);
    });

    it('counts a frame that is locked too', () => {
      const { onChange } = setup();
      // The address field (locked) starts at 20 mm, 50 mm: (40, 100) px.
      pull(screen.getByTestId('ruler-left'), { x: 44, y: 104 }, { x: -8, y: 104 });
      release();
      expect(guidesOfLast(onChange)).toEqual([V(20)]);
    });
  });

  describe('snapping of an element to guides', () => {
    it('puts a free logo that is moved exactly onto a vertical guide with its left edge', () => {
      const logo = withLayout((layout) => ({ ...layout, guides: [V(30.3)], letterhead: { ...layout.letterhead, logo: { ...layout.letterhead.logo, free: { anchor: 'left', xMm: 20, yMm: 10 } } } }));
      const { onChange } = setup({ working: logo });
      // Moved by 10.5 mm the left edge is at 30.5; the guide at 30.3 takes it: not a multiple of half a millimetre.
      drag(screen.getByTestId('frame-logo'), { x: 100, y: 40 }, { x: 100 + 2 * 10.5, y: 40 });
      release();
      expect(lastOf(onChange)[0].layout.letterhead.logo.free).toEqual({ anchor: 'left', xMm: 30.3, yMm: 10 });
    });

    it('snaps the right edge to a vertical guide: exactly, and highlights the guide meanwhile', () => {
      const logo = withLayout((layout) => ({ ...layout, guides: [V(91.3)], letterhead: { ...layout.letterhead, logo: { ...layout.letterhead.logo, free: { anchor: 'left', xMm: 20, yMm: 10 } } } }));
      const { onChange } = setup({ working: logo });
      // The right edge goes from 80 to 90.5 mm; the guide at 91.3 is 0.8 mm away (3 px at most).
      drag(screen.getByTestId('frame-logo'), { x: 100, y: 40 }, { x: 100 + 2 * 10.5, y: 40 });
      expect(screen.getByTestId('guide-0')).toHaveAttribute('data-hit', 'true');
      release();
      expect(lastOf(onChange)[0].layout.letterhead.logo.free).toEqual({ anchor: 'left', xMm: 31.3, yMm: 10 });
    });

    it('snaps the top edge to a horizontal guide and each axis by itself', () => {
      const logo = withLayout((layout) => ({ ...layout, guides: [V(41.2), H(20.4)], letterhead: { ...layout.letterhead, logo: { ...layout.letterhead.logo, free: { anchor: 'left', xMm: 20, yMm: 10 } } } }));
      const { onChange } = setup({ working: logo });
      drag(screen.getByTestId('frame-logo'), { x: 100, y: 40 }, { x: 100 + 2 * 20.5, y: 40 + 2 * 10 });
      release();
      expect(lastOf(onChange)[0].layout.letterhead.logo.free).toEqual({ anchor: 'left', xMm: 41.2, yMm: 20.4 });
    });

    it('does not snap beyond six pixels, and not to guides that are hidden', () => {
      const logo = withLayout((layout) => ({ ...layout, guides: [V(45)], letterhead: { ...layout.letterhead, logo: { ...layout.letterhead.logo, free: { anchor: 'left', xMm: 20, yMm: 10 } } } }));
      const far = setup({ working: logo });
      // The left edge reaches 40.5 mm; the guide is 4.5 mm = 9 px away.
      drag(screen.getByTestId('frame-logo'), { x: 100, y: 40 }, { x: 100 + 2 * 20.5, y: 40 });
      release();
      expect(lastOf(far.onChange)[0].layout.letterhead.logo.free?.xMm).toBe(40.5);
    });

    it('does not snap to a guide that is hidden', () => {
      const logo = withLayout((layout) => ({ ...layout, guides: [V(41.2)], letterhead: { ...layout.letterhead, logo: { ...layout.letterhead.logo, free: { anchor: 'left', xMm: 20, yMm: 10 } } } }));
      const { onChange } = setup({ working: logo, showGuides: false });
      drag(screen.getByTestId('frame-logo'), { x: 100, y: 40 }, { x: 100 + 2 * 20.5, y: 40 });
      release();
      expect(lastOf(onChange)[0].layout.letterhead.logo.free?.xMm).toBe(40.5);
    });

    it('takes the dragged corner of a resized free frame to a guide and leaves the opposite corner', () => {
      const frame = withLayout((layout) => ({ ...layout, guides: [V(184.4), H(40.6)], letterhead: { ...layout.letterhead, contact: { ...layout.letterhead.contact, free: { anchor: 'left', xMm: 130, yMm: 10, widthMm: 60, maxHeightMm: 25 } } } }));
      const { onChange } = setup({ working: frame });
      // The bottom right corner is at (190, 35) mm and is dragged by (-5, +5) mm: it is at (185, 40), near both guides.
      drag(screen.getByTestId('frame-free-resize-se'), { x: 380, y: 70 }, { x: 370, y: 80 });
      release();
      expect(lastOf(onChange)[0].layout.letterhead.contact.free).toEqual({ anchor: 'left', xMm: 130, yMm: 10, widthMm: 54.4, maxHeightMm: 30.6 });
    });

    it('lets the range win over a guide, and with a kept ratio the nearer guide leads', () => {
      const logo = withLayout((layout) => ({ ...layout, guides: [V(150), H(36)], letterhead: { ...layout.letterhead, logo: { ...layout.letterhead.logo, free: { anchor: 'left', xMm: 20, yMm: 10 } } } }));
      const { onChange } = setup({ working: logo });
      // Ratio 3:1. The bottom right corner (80, 30) goes to (88, 31): no guide near it.
      drag(screen.getByTestId('frame-logo-resize-se'), { x: 160, y: 60 }, { x: 176, y: 62 });
      release();
      expect(lastOf(onChange)[0].layout.letterhead.logo).toMatchObject({ widthMm: 68, heightMm: 22.7 });
      // The guide at 150 mm wants a width of 130, above what the heights allow at this ratio (30 mm high, so 90 wide): no snap.
      drag(screen.getByTestId('frame-logo-resize-se'), { x: 160, y: 60 }, { x: 300, y: 60 });
      release();
      expect(lastOf(onChange)[0].layout.letterhead.logo.widthMm).toBe(90);
    });

    it('takes the corner of a placed logo that grows in its place to a guide', () => {
      const placed = withLayout((layout) => ({ ...layout, guides: [V(101.2)] }));
      const { onChange } = setup({ working: placed });
      // The logo stands at the left place, 20 to 80 mm; its bottom right corner is dragged by 20 mm to 100 mm: the guide at 101.2 takes it.
      drag(screen.getByTestId('frame-logo-resize-se'), { x: 160, y: 60 }, { x: 200, y: 60 });
      expect(screen.getByTestId('guide-0')).toHaveAttribute('data-hit', 'true');
      release();
      expect(lastOf(onChange)[0].layout.letterhead.logo).toMatchObject({ place: 'left', widthMm: 81.2, heightMm: 27.1 });
    });

    it('does not snap when a place is chosen, and a footer column only changes its order', () => {
      const placed = withLayout((layout) => ({ ...layout, guides: [V(131)] }));
      const { onChange } = setup({ working: placed });
      drag(screen.getByTestId('frame-contact'), { x: 280, y: 30 }, { x: 100, y: 30 });
      release();
      expect(lastOf(onChange)[0].layout.guides).toEqual([V(131)]);
      expect(lastOf(onChange)[0].layout.letterhead.contact).toMatchObject({ place: 'left' });
    });
  });
});
