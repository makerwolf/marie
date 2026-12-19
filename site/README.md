# The website of MARIE

The public website on GitHub Pages: what MARIE is, a tour in pictures, the handbook, the background, and the
documents for developers. It is for people who use MARIE first, and it leads developers to their documents
without putting them in everybody's way.

The site is German where the handbook is German, and English under `/en/` for the documents that are English.

## Where the pages come from

| Part of the site | Source |
|---|---|
| Home, tour, background, trying it, taking part | `site/pages` (written for the website) |
| Handbook, `/handbuch/` | `docs/handbuch`, as it is; its index page orders the navigation |
| Development, `/en/development/` | `docs/VISION.md`, `ARCHITECTURE.md`, `DATA_MODEL.md`, `ROADMAP.md`, `DEPLOYMENT.md`, `docs/adr`, `CONTRIBUTING.md` |
| Screenshots | `docs/assets/screenshots`, written by `site/scripts/screenshots.mjs` |

`site/sources.mjs` lists what is published. A document that is not listed stays on GitHub, and a link to it leads
there. The questions for the tax advisor and the provisional answers are left out on purpose: statements nobody
has reviewed would gain weight on a website they do not have.

Nothing is copied into the repository. `site/scripts/prepare.mjs` assembles the pages in `site/.content` (ignored
by git) before every build: it rewrites the relative links, names the source file for the link "view on GitHub",
and places a screenshot under the title of the handbook pages that `site/screenshots.json` names.

## Commands

| Command | What it does |
|---|---|
| `pnpm site:dev` | The site on a local port, rebuilt on a change of `site/pages` or the theme (a change under `docs/` needs a restart) |
| `pnpm site:build` | Builds the site to `site/.vitepress/dist`; fails on a link that leads nowhere. Part of `pnpm check` |
| `pnpm --filter @marie/site run preview` | Serves the built site (restart it after a new build) |
| `pnpm site:screenshots [directory]` | Writes the screenshots from a screenshot run of the end-to-end tests |

## Screenshots

The pictures show the application with the invented data of the end-to-end tests. To renew them:

```bash
pnpm db:up
```

```bash
MARIE_E2E_SCREENSHOTS=1 pnpm test:e2e
```

```bash
pnpm site:screenshots
```

The last step needs `cwebp` (on a Mac: `brew install webp`). `site/screenshots.json` chooses the pictures and the
part of each that is shown; a picture of a scrolled page has its header at `top`. Look at every picture before
committing it: a test may hold text that is right for the test and wrong for a website.

## Publishing

`.github/workflows/pages.yml` builds and publishes on every push to `main` that changes `site/` or `docs/`. In the
repository settings, "Pages, Build and deployment, Source" must be "GitHub Actions". The address is
`https://makerwolf.github.io/marie/`; for a domain of its own set `MARIE_SITE_BASE=/` in the workflow and add the
domain in the Pages settings.

## Design

VitePress with its default theme, MARIE's colours and the Inter typeface (served with the site: a visitor's
browser asks no other server). The parts of the home page are HTML classes in `.vitepress/theme/custom.css`; the
components are `Shot` (a screenshot, light and dark) and `Flow` (the five stages).
