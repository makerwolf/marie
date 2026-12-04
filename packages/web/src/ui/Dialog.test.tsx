import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dialog } from './Dialog';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Dialog ResizeObserver lifecycle', () => {
  it('creates one ResizeObserver while open across re-renders and disconnects it on close', () => {
    const observe = vi.fn();
    const disconnect = vi.fn();
    const instances: ResizeObserverCallback[] = [];

    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        instances.push(cb);
      }
      observe = observe;
      disconnect = disconnect;
      unobserve = vi.fn();
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver);

    const { rerender, unmount } = render(
      <Dialog open={false} onClose={() => undefined} labelledBy="t">
        <p id="t">Closed</p>
      </Dialog>,
    );
    expect(instances).toHaveLength(0);

    rerender(
      <Dialog open={true} onClose={() => undefined} labelledBy="t">
        <p id="t">Open 1</p>
      </Dialog>,
    );
    expect(instances).toHaveLength(1);
    expect(observe).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledTimes(0);

    // Re-rendering while still open must not recreate the ResizeObserver.
    rerender(
      <Dialog open={true} onClose={() => undefined} labelledBy="t">
        <p id="t">Open 2</p>
      </Dialog>,
    );
    expect(instances).toHaveLength(1);
    expect(observe).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledTimes(0);

    // Closing disconnects the observer.
    rerender(
      <Dialog open={false} onClose={() => undefined} labelledBy="t">
        <p id="t">Closed again</p>
      </Dialog>,
    );
    expect(disconnect).toHaveBeenCalledTimes(1);

    unmount();
  });
});
