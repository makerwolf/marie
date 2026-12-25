# Spike 0046: what a desktop app for macOS can do

For [ADR-0072](../adr/0072-desktop-app-for-macos.md), slice 0 (2026-12-25). The probe is `macos/spike-desktop/`; it stays on the branch
`spike/desktop-app` and is not merged.

## Shown by the probe's self-check

`MARIE Probe --self-check`, against small servers it starts itself on macOS 27.3; never against a MARIE server.

- Two installations on `127.0.0.1` with different ports share cookies in one data store, and do not with a store each.
- The app can read the `HttpOnly`, `SameSite=Strict` session cookie from the store and use it with `URLSession`; the page cannot read it.
- `window.dispatchEvent(new Event('beforeunload', {cancelable: true}))` tells whether the page has unsaved input, for a handler that calls
  `preventDefault()` as `useDraftEditor.ts` does. A handler that only returns a text is not noticed.
- Downloads arrive with bytes and names: attachments, links with `download`, and `blob:` links as `downloadBlob` builds them.
- New tabs, links to other sites and a page-started change to another https site (the bank) can be told apart.
- `window.open` does not pass the navigation rules; the app has to decide again in `createWebViewWith`.
- The page has no `window.webkit.messageHandlers` when the app adds none.
- The receiver takes a two-page PDF unchanged and turns PNG and TIFF into JPEG (from an invented pasteboard, not from an iPhone).
- A share extension can be built without an Xcode project. Whether macOS offers it is not shown.

## Shown with the owner's iPhone (2026-12-25)

- First build: the scan arrived from the menu "Ablage". The entry was grey in the panel, and the toolbar button did not work.
- Cause, measured with `--menu-check`: AppKit fills and enables only the import entry of the main menu's "Ablage". A new entry with
  `importFromDeviceIdentifier` stays grey in `popUp`, in `popUpContextMenu`, in a second menu of the menu bar and in the menu of a status item, and no
  responder is asked. Why is not known. Apple's article reads as if contextual menus got the entry by themselves; here they did not get a usable one.
- Correction: the entry of "Ablage" is moved into the other menu while that one is open, then put back. Active or inactive app made no
  difference to the entry.
- Second build: the owner reports that the scan arrives everywhere. Two files were saved in that run; the log with the entry points was not
  seen, so which of the three ways they came from is not known.
- Three scans in all: PDF, one page each, 869 to 1376 kB, no text layer, 612 x 792 points (US Letter, not A4). Only type, size and page count were
  read, not the contents.
- In one measurement the menus of toolbar and panel closed at once; the cause is unknown.
- 1Password did not fill the sign-in by itself.
- Built with a team, the share extension is known to macOS (`pluginkit -m`).

## Not tried

A single photo, several pages in one scan, the shortcut of 1Password, the question about unsaved input in a real draft, sharing a file, the
sign-in at the bank, "Sitzung prüfen" against a MARIE server.
