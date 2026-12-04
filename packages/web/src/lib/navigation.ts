/**
 * Leaving the application for another address (a full page load, same tab), for example to the page of a bank. It sits behind
 * an object so that a test can replace `go` and see where the browser would have gone.
 */
export const hardNavigation = {
  go(url: string): void {
    window.location.assign(url);
  },
};
