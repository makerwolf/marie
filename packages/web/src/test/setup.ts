import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';

// `findBy…` and `waitFor` give up after 1 s by default. The first page of a test file loads its modules in that time, and on a busy
// machine (CI, 2026-12-27) that took longer. A test that passes does not wait longer because of this.
configure({ asyncUtilTimeout: 10_000 });

afterEach(() => cleanup());

// jsdom has no modal dialog: a small stand-in that keeps `open` and the close event.
if (typeof HTMLDialogElement !== 'undefined') {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.show ??= function show(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
}

// jsdom does not implement scrolling; the router's scroll restoration calls it.
if (typeof window !== "undefined") window.scrollTo = () => undefined;
if (typeof window !== "undefined") window.scrollBy = () => undefined;

globalThis.requestAnimationFrame ??= (callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()), 0) as unknown as number;

// jsdom has no layout: ProseMirror (the rich-text field) asks the document which element lies at a point and for the rectangles of a range.
if (typeof document !== 'undefined') document.elementFromPoint ??= () => null;
if (typeof Range !== 'undefined') {
  Range.prototype.getClientRects ??= () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect(0, 0, 0, 0);
}
