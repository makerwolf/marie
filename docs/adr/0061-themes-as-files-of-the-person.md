# ADR-0061: Themes are files of colours that belong to the person

- Status: Accepted (2026-12-18)
- Decided by: the owner, in three question rounds on 2026-12-18 (Q1 to
  Q19, every answer as proposed)
- Date: 2026-12-18
- Builds on: [ADR-0018](0018-web-app-first-slice.md) (the interface is
  MARIE's own; light and dark from design tokens)

## Context

The web app has one look in a light and a dark variant. All colours are
design tokens in `packages/shared-ui/tokens.css`; the choice light, dark
or "as the system" is stored in the browser (`marie.theme`) and applied
by `init.js` before the first paint. The server stores no preference of
a person, the language is in the browser too.

The owner wants themes: a theme is a file that holds the colours, which
a person can upload, keep and pass on, as with the layout files of
[ADR-0050](0050-document-layouts.md). The choice is stored with the
person on the server.

The content security policy allows only stylesheets of the own server
(`style-src 'self'`) and no inline script, so a theme reaches the page
as values a script sets through the CSSOM.

## Decision

### 1. A theme is colours only

A theme changes the colour tokens and nothing else: no font, no radius,
no spacing. Other tokens would move the layout of every page, and the
keyboard, phone and accessibility tests hold for today's measures only.
The file carries a version, so more can come later.

The colour tokens of a palette: `bg`, `surface`, `surface-sunken`,
`line`, `line-strong`, `text`, `text-muted`, `accent`, `accent-hover`,
`on-accent`, `accent-soft`, `danger`, `danger-soft`, `ok`, `ok-soft`,
`warn`, `warn-soft`, `focus`, `shadow`, `backdrop`. `--guide` is not
part of a theme: it is drawn over the document page, which is white in
every theme.

### 2. The file

```json
{
  "format": "marie-theme",
  "version": 1,
  "name": "Wald",
  "light": { "accent": "#1f6b3a", "bg": "#faf9f5" },
  "dark": { "accent": "#7fd39a" }
}
```

- `light`, `dark` or both. A theme with one palette fixes the mode: the
  choice light / dark / system stays a choice of its own, works when the
  theme has both palettes and is disabled, with a sentence, when it has
  one.
- A token that is missing takes the value of the standard palette of the
  same mode. A theme that changes accent and surfaces stays a short
  file.
- An unknown key anywhere is refused, as with layouts.
- Values are `#rrggbb` only; `backdrop` may be `#rrggbbaa`. No other CSS
  colour syntax: the values end in a stylesheet, so they are read
  strictly, and the contrast is computed from them. `shadow` is the
  colour of the shadow; its geometry and the two opacities of the mode
  stay MARIE's.
- At most 16 KB, the name 1 to 60 characters.

### 3. Contrast is checked, and a file that fails is refused

MARIE keeps WCAG 2.2 AA. On upload the completed palettes are checked,
and a file that fails is refused with the list of the pairs, each with
its ratio and the ratio needed:

- 4.5:1 for `text`, `text-muted`, `accent`, `danger`, `ok`, `warn` on
  `bg`, `surface` and `surface-sunken`; `on-accent` on `accent` and
  `accent-hover`; `text` and the own colour on each soft surface
  (`accent` on `accent-soft`, `danger` on `danger-soft`, `ok` on
  `ok-soft`, `warn` on `warn-soft`).
- 3:1 for `line-strong` and `focus` on `bg` and `surface` (WCAG 1.4.11).

The list is fixed by the rule that the standard palettes pass it; a test
holds that. A pair of this list that the standard itself misses is left
out and named under "As built".

A stored theme that no longer passes after an update of MARIE (a new
token took its standard value) stays in use. The settings page names the
pairs; the person downloads the file, completes it and uploads it again.
An update never takes a chosen look away silently.

### 4. Themes and the choice belong to the person

A theme belongs to the person who uploaded it, not to an organization
and not to the installation: the choice is personal, and a tax advisor
with access to three organizations wants one look in all of them. It is
passed on as a file.

- At most 20 themes per person. Every upload makes a new theme; nothing
  is overwritten, there are no versions. A theme can be renamed,
  downloaded and deleted. When the chosen theme is deleted, nothing is
  chosen any more.
- The choice is one value at the person: nothing chosen, a built-in
  theme, or an own theme.
- The mode (light / dark / system) stays in the browser, per device:
  dark on the laptop in the evening and light on the phone in the sun is
  the ordinary case, and "system" is a statement about the device.
- The language stays in the browser (Q19). The place where the choice is
  stored is built so that it can follow later.
- No default of the installation (Q18): it would need a library of the
  installation beside the person's and an answer to who keeps it. Open.

### 5. Routes of the person, not commands

Themes are read and changed through routes of the signed-in person
(`/api/me/…`), not through commands. This is the first exception to
"everything is a command", for these reasons: a command belongs to an
organization, is written to its audit log and becomes a tool of
connected agents. A theme is no bookkeeping, is none of an
organization's business and nothing an agent should change.

### 6. Built-in themes

MARIE brings four themes in the same format, each light and dark:
"Standard" (today's colours), "Hoher Kontrast" (7:1 for text), "Wald"
(a green accent, warm surfaces) and "Graphit" (neutral surfaces, an
accent nearly without colour). They are MARIE's own palettes
(ADR-0018). They can be downloaded as a starting point and cannot be
deleted or renamed.

When a person has chosen nothing and the system asks for more contrast
(`prefers-contrast: more`), MARIE uses "Hoher Kontrast", as "system"
does for light and dark. A choice, also of "Standard", always wins.

### 7. Where a theme shows

- In the web app. The browser keeps a copy of the colours of the theme
  last loaded (colours only, no name), so the first paint and the
  sign-in page of this device are right; it stays after signing out, as
  language and mode do. `init.js` applies the copy and reads every value
  as strictly as the server does.
- Not on the consent pages for agents: a page that asks for a grant
  looks the same for everyone. (It follows `prefers-contrast` through
  the shared stylesheet, as it follows the dark mode.)
- Not in documents. PDFs are the matter of the layouts (ADR-0050).

### 8. Words

German: the section "Erscheinungsbild" with the fields "Farbschema" and
"Hell / Dunkel". English: "Appearance", "Colour theme", "Light / dark".
In code and documents the thing is a `theme`, light and dark its `mode`.

### 9. Slices

1. The file format, the check, the storage, the routes, the built-in
   themes, the settings section, the handbook.
2. An editor in the web app: colour fields, a preview, the contrast
   shown while editing.

## Consequences

- A person can make MARIE hard to look at, but not hard to read: the
  refusal of section 3 is the only limit on taste.
- Every new colour token from now on needs a value in each built-in
  palette and counts as "missing" in every stored theme.
- The first data of a person that is not sign-in data lives on the
  server; it is deleted with the person.

## As built (2026-12-19, slice 1)

Migration 0101. No command, no MCP tool, no audit event.

- `packages/shared-ui/src/theme.ts` is the one place that knows the
  format: strict reading, completion from the standard palettes, the
  contrast check (32 pairs per mode, all pairs of section 3; the
  standard palettes pass every one, none was left out), the four
  built-in themes (`standard`, `high-contrast`, `forest`, `graphite`)
  and the CSS values of a palette. A test holds the standard and the
  high-contrast palettes equal to `tokens.css`.
- `tokens.css` carries the high-contrast palettes under
  `prefers-contrast: more` for a page without the attribute
  `data-theme-chosen`; the web app sets that attribute for any choice.
- Table `user_theme` and column `app_user.theme_choice` (`builtin:<key>`
  or the id of an own theme), reached through SECURITY DEFINER functions
  only, as the sessions are.
- Routes: `GET` and `POST /api/me/themes`, `PATCH` and `DELETE
  /api/me/themes/<id>`, `GET /api/me/themes/<ref>/export`, `PUT
  /api/me/theme-choice`. Refusals `theme_invalid`, `theme_contrast`,
  `theme_limit`, `theme_builtin`.
- Web: the colours go to `<html>` through `style.setProperty`; the
  browser copy is `marie.themeColors` (complete palettes, or the word
  `standard`), read by `init.js` and by the app with the same strictness
  (a test compares the two). The settings section "Erscheinungsbild"
  holds language, "Farbschema", "Hell / Dunkel", the own themes
  (upload, rename, download, delete) and the built-in themes as
  templates. Handbook: `docs/handbuch/einstellungen.md`.

Known limits:

- Uploading does not choose the new theme; the person chooses it above.
- The copy in the browser is refreshed when the app loads behind the
  sign-in; a theme changed on another device shows the old colours until
  then. A second person who signs in on the same browser sees the first
  person's colours on the sign-in page.
- A choice of a built-in key that a later version no longer knows counts
  as nothing chosen; the stored value stays.
- The palettes of "Hoher Kontrast", "Wald" and "Graphit" were checked by
  numbers and by the accessibility check of the e2e test on the settings
  page (light and dark), not on other pages; "Wald" and "Graphit" share
  some status colours with the standard.
- Parts of the app that draw with fixed colours (the document page and
  the guides of the layout editor) do not follow a theme, by intention.
- The first paint on the sign-in page is covered by the unit test of
  `init.js`, not by a browser test.
- Not seen by the owner, on a phone or with a screen reader; the
  sentences were not read by the owner.
- The editor (slice 2) and a default of the installation are not built.
