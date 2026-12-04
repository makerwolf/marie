# Spike 0019: the web app's foundation (ADR-0018, step 1b)

Status: built and tested on 2026-11-26. A React single-page app (`@marie/web`) that a self-hoster opens after
`pnpm server`: first-run setup, sign-in with password and authenticator code, app shell, read-only journal, settings.
Receipt inbox, review, approvals and the VAT screens come on this foundation in later steps.

## Running it

Production-like (one origin, one process):

```bash
pnpm db:migrate
pnpm web:build                                   # writes packages/web/dist
MARIE_WEB_DIR=packages/web/dist pnpm server      # or put MARIE_WEB_DIR in .env
```

Open `http://127.0.0.1:3940`. A fresh database prints the setup token; the app opens the setup.

Development (hot reload, one origin for the browser):

```bash
# terminal 1: the server, told the origin the browser will use
MARIE_PUBLIC_ORIGIN=http://localhost:5173 pnpm server
# terminal 2: Vite on http://localhost:5173, proxying /api to the server
pnpm web:dev
```

Vite proxies `/api` to `MARIE_API_ORIGIN` (default `http://127.0.0.1:$MARIE_PORT`, port 3940). The browser only ever talks to
`localhost:5173`, so `Origin`, `Sec-Fetch-Site` and the cookie are same-origin and the server's CSRF checks are unchanged.
`MARIE_PUBLIC_ORIGIN` is needed when the server has one configured (the check compares `Origin` with it); with it unset the
server derives the origin from `Host`, which the proxy forwards unchanged, so that works too. An end-to-end test covers both
the accepted request and a refused foreign origin.

Tests: `pnpm check` (includes the web unit and component tests, the build check, the generated-client drift check),
`pnpm test:e2e` (Chromium against the real server and a throw-away database; needs `MARIE_TEST_DATABASE_URL`, default is the
dev container's superuser URL like `test:db`). Screenshots of every screen in both themes and languages:
`.data/e2e-screenshots/<locale>-<theme>/` (git-ignored), written only with `MARIE_E2E_SCREENSHOTS=1` or
`MARIE_E2E_SCREENSHOTS=<directory>` since 2026-12-04 (the checks of a run do not need them). Chromium is installed with
`pnpm --filter @marie/web exec playwright install chromium`.

## Server changes (all of them)

1. **Two new commands** in `packages/ledger/src/tax-profile.ts` (registered next to the tax profile commands, with a test in
   `packages/server/src/country-commands.test.ts`). The brief assumed the country module's schemes and chart template were
   reachable through existing commands; they were not (`chart.install_template` takes the template from its caller), and a
   browser must not bundle country rules:
   - `tax_profile.options` (read): the schemes of the organization's country module with `chargesVat`, `mayDeductInputVat`,
     the forced profit-VAT treatment, the defaults of the first set-up (the dev bootstrap's: cash basis, monthly filing where
     VAT is charged, net treatment unless forced) and the module's knowledge range.
   - `chart.install_country_template` (`ledger:write`, risk `book`, idempotent): installs the module's template for a scheme
     and date, in the module's first locale unless one is given.
2. `.env.example`: comments for `MARIE_WEB_DIR=packages/web/dist` and the dev setup. `.gitignore`: Playwright output.
3. No change to the content security policy: the build needs none (no inline script or style; fonts and images are same-origin).
   No change to static serving.

Repository-level: root `tsconfig.json` references `packages/web`; `vitest.config.ts` became a two-project config (node, web);
`package.json` scripts `web:build`, `web:dev`, `web:generate`, `check:api-client`, `test:e2e`, and `check` runs the drift check.

## Structure of the package

```
packages/web/
  index.html, public/ (mark.svg, mark-maskable.svg, manifest.webmanifest, init.js)
  build/icons.ts        Vite plugin: PNG icons from the SVG marks (resvg) at build time
  vite.config.ts        build + dev proxy
  src/api/              client.ts (apiRequest, callCommand), errors.ts, auth.ts (non-command endpoints),
                        hooks.ts (TanStack Query), generated.ts (GENERATED)
  src/i18n/             messages-de.ts (source of the keys), messages-en.ts, translator.ts, format.ts, errors.ts, index.tsx
  src/app/              App, router.tsx, Shell, nav.ts, palette.tsx, CommandPalette, shortcuts.tsx, theme.tsx
  src/ui/               Alert, Field, Dialog (native <dialog>), Popover, Icon, Mark, PageHeader, Preferences
  src/features/         auth (setup, sign-in, TOTP, recovery codes), start (first tax settings), journal, settings, placeholders
  src/styles/           tokens.css, base.css (+ CSS modules per component)
  e2e/                  Playwright: harness.ts (server + DB + clock), fixtures.ts, app.spec.ts, dev-proxy.spec.ts
```

**How the next screens plug in.** A new area is (1) one entry in `app/nav.ts` (label key, icon, `g`-chord, roles that never get
it), (2) one route in `app/router.tsx` under `appRoute`, (3) a folder under `features/` that reads with
`useCommandQuery(name, input)` / `commandQuery` and writes with `useCommandMutation(name)` or `callCommand`, (4) messages in both
language files (a type error or the key test fails otherwise). Replace the `ComingNext` route element with the screen. Screens
may contribute items to the command palette with `usePaletteItems(source, items)`; the palette will list commands from
`COMMAND_META` (scope, risk) the same way. Upload (receipt inbox) needs `POST /api/files/receipts` with `X-Marie-File-Name`:
add it to `api/` next to `client.ts` (use XHR for progress); PDFs cannot be shown in Chromium's viewer under the server's
`sandbox` CSP, as spike 0018 notes: render them in the page.

## The generated client and its drift check

`scripts/generate-api-client.mjs` builds the command registry exactly as the server does, takes the **owner's** catalog
(`buildCatalog`, the same code behind `GET /api/commands`), and writes `packages/web/src/api/generated.ts`: the input and
output TypeScript type of every command (from the JSON Schema), name, scope, risk and inverse, and the catalog version.
Decision: **checked in**, not generated at build time. The types are reviewed with the commands that change them, the web
build does not need a running server or a database, and `pnpm check` runs `generate-api-client.mjs --check` after `tsc -b`, so a
command that changes without regenerating fails. `callCommand(name, input)` is typed from it; there is no runtime
validation in the browser (the server is the authority). The endpoints that are not commands (sign-in, session, setup) are
typed by hand in `api/auth.ts` from the spike 0018 description. Regenerate with `pnpm web:generate`.

Error handling (`api/errors.ts`, `i18n/errors.ts`): one `ApiError` (status, `reason`, `code`, `retryAfterSeconds`, `attemptsLeft`,
`ref`) or `NetworkError`; a 401 on a call that expected a session sends the user to `/sign-in?redirect=<place>` (checked to be a
path of this app); 429 shows the wait (the button counts down); 500 shows the reference; domain codes and reasons have sentences
in both languages, anything else shows the server's text and the code. A 202 (confirmation required) is treated as an error: the
change did not happen.

## Design foundation

Direction: calm, typographic, dense where numbers are compared. System fonts, tabular lining numerals for every amount (right
aligned), one accent (a light, fresh blue, `#2563eb` light and `#7ab4ff` dark, since owner feedback round 1; it was an ink violet before; the status colours and the neutral info tint are kept clearly apart from it), warm neutrals. Tokens are custom
properties in `styles/tokens.css` (colours, a 1.125 type scale, a 4 px space grid, radius, tap size); dark values apply with
`prefers-color-scheme` and with the manual switch (`data-theme`, set before the first paint by `public/init.js`, an external
file because the CSP allows no inline script). Rules: focus ring on every control (3 px, 2 px offset); controls at least 2.75 rem
high; status is a word plus a shape (filled dot posted, hollow dot draft, diamond reversal), "this session" is a framed word,
the current navigation item has a bar, the palette's chosen row has a bar; reduced motion is respected; forced-colours keeps
the shapes. Contrast was measured when choosing the palette (text 16:1, muted 6.5:1, accent 4.95:1, white text on the accent 5.17:1; dark muted 7.5:1, dark accent 8.67:1) and axe checks it
in the browser on every screen in both themes. Layout: bottom navigation under 56 rem, side navigation above; journal rows turn
into small cards on a phone; scroll regions are focusable.

Amounts: integer minor units, formatted from an exact decimal string. de-AT shows `1.234,56 €`. The CLDR data of `de-AT`
itself groups four-digit numbers with a space and puts the symbol in front (`€ 1.234,56`), which breaks a column; the number
separators come from `de` and the symbol follows with a no-break space, as the brief wants. en: `€1,234.56`; dates `26.11.2026`
and `26 Nov 2026`.

## i18n

`messages-de.ts` is the source of the key type; `messages-en.ts` is `Record<keyof de, string>`, so a missing key does not compile.
A test also checks equal key sets, valid ICU, equal placeholders, plurals, the formal "Sie", and that every `reason` of the API
and the common domain codes have a message. Locale: stored choice, then the browser (`de*` gives de-AT, `en*` gives en, anything
else de-AT); the switch is in the user menu, the settings and the palette; a change in another tab applies here (storage event).

## Dependencies added

| Package | Version | Licence | Why |
| --- | --- | --- | --- |
| react, react-dom | 19.3.1 | MIT | the UI |
| @tanstack/react-router | 1.170.46 | MIT | typed code-based routes, `beforeLoad` guards with redirect (sign-in, first set-up) |
| @tanstack/react-query | 5.108.4 | MIT | server-state cache, paging, mutations |
| intl-messageformat | 12.2.1 | BSD-3-Clause | ICU messages (FormatJS); without react-intl, a 40-line provider is enough |
| qrcode-generator | 2.0.4 | MIT | QR code, drawn as SVG paths in the browser |
| vite, @vitejs/plugin-react | 8.3.8 (8.4.0 was inside the release-age gate), 6.3.0 | MIT | build and dev server |
| @resvg/resvg-js | 2.6.2 | MPL-2.0 | PNG icons from the SVG at build time |
| vitest, jsdom, @testing-library/react, user-event, jest-dom | ^5.1.1, 31.0.1, 16.3.3, 14.6.13, 8.0.0 | MIT | component tests |
| @playwright/test, @axe-core/playwright | 1.65.1, 4.14.1 | Apache-2.0, MPL-2.0 | end-to-end tests, accessibility checks |
| @types/react, @types/react-dom | 19.3.2, 19.3.0 | MIT | types |

All licences were already on the allow list (MPL-2.0, BSD-3-Clause), so `check-licenses.mjs` is unchanged. No headless-primitive
library: the modal dialogs use the native `<dialog>` (focus trap, inert background, Escape, focus return come from the browser),
the user menu and organization switch are small disclosures, the palette is a combobox with a listbox written to the ARIA
authoring practices. Fewer dependencies, no look imposed. No CSS framework, icon font, external font, analytics or CDN.

## PWA

Manifest (name, colours, `standalone`, SVG and PNG icons including a maskable one) and an `apple-touch-icon`. The mark is
drawn for MARIE (an "M" over a ledger rule); sources `public/mark.svg` and `mark-maskable.svg` are checked in (SVG is not a
guarded type in `check-files.mjs`, so that check is unchanged); PNGs are build output. **No service worker**: current
Chromium and Safari install from a manifest alone, and a service worker would be a second cache in front of an API whose
answers must never be served stale. A test asserts that the build has none and that no API data is cached. Offline capture
(later) will bring a service worker with a deliberate scope.

## Accessibility results

Axe (WCAG 2.0/2.1/2.2 A and AA tags) runs in Chromium on every screen of the story in four combinations (de-AT and en, light and
dark) and on three screens at 360 px: **zero serious or critical violations**. Covered: setup (4 steps), tax settings, journal
(empty, list, detail), receipts placeholder, command palette, shortcuts help, sign-in and code step, settings. Fixed on the
way: scrollable table regions are keyboard-focusable and labelled. Also by construction: labels, `aria-describedby` for hints and
errors, `role="alert"` for errors, headings take focus after a navigation, skip link, `aria-current`, tab order follows the
visual order. **Not done:** a manual screen-reader pass (VoiceOver/NVDA), keyboard-only testing beyond the scripted paths, a
check at 200 % zoom and with Windows high-contrast.

## What is not built

Receipt inbox, review, approvals, VAT screens (honest placeholder pages); reversal and filters beyond status in the journal;
user and organization management; passkeys; password reset by e-mail; a screen for the file access log; commands in the palette.

## Open points

- `journal.list` returns entries without lines, so each row fetches `journal.get` for its amount (25 small requests per page,
  cached and shared with the detail page). A `debitTotal` in the list output would remove them. The list is oldest first
  (id order) with no way to ask for newest first; a journal wants date order and an order option.
- Switching the VAT scheme after an abandoned attempt installs the second scheme's accounts next to the first's; the chart
  template command never removes accounts.
- The TOTP code that confirms setup is spent, so the first sign-in waits up to 30 s or uses a recovery code. The page says so.
- Date input is the browser's native control (its format follows the browser, not the app language).
- Secrets (TOTP key, recovery codes) live in React state only; reloading in the middle of the authenticator step means repeating
  step 1 with the same token (the API replaces the attempt).
- Tax texts in the set-up (scheme names and consequences) are descriptions from the scheme flags, not advice; the wording should
  be reviewed by the tax advisor.
- `GENERATED_COMMANDS_VERSION` is the owner's catalog; members get a different version, so the client does not compare it with
  `commandsVersion` at run time.
