# Contributing to MARIE

Thank you for considering a contribution. MARIE is at an early stage; the
planning documents in [docs/](docs/) describe where it is going.

## Ground rules

- **Language:** code, comments, documentation and commit messages are in
  English. The application itself is multilingual, starting with German
  (Austria).
- **Licence:** contributions are licensed under the
  [EUPL-1.2](LICENSE), like the rest of the project.
- **Sign your commits (DCO):** every commit must carry a `Signed-off-by` line,
  which certifies the [Developer Certificate of Origin](https://developercertificate.org/):
  that you wrote the change or have the right to submit it under the
  project's licence. Add it with `git commit -s`.
- **No real data:** never commit real receipts, invoices, bank statements or
  personal data, also not in tests or issues. Use made-up data.
- **Dependencies:** a new dependency needs a licence on the allow list in
  `scripts/check-licenses.mjs`. Anything else needs a decision first.

## Tax and legal rules

Rules in a country module are law turned into code. Every rule and number
needs:

1. a source (the paragraph of the law or an official page) and the date it
   was read;
2. a validity period;
3. a conformance fixture with the expected result.

Do not add rules from memory, from blog posts or from other software. If you
are unsure whether a rule is right, open an issue and say so.

## Architecture rules

- The core knows no country. Country-specific logic goes into a country
  module behind the interface in `packages/country-api`.
- Everything the application can do is a command in the command layer. User
  interface, API and MCP server are adapters that call commands.
- Issued documents and posted entries are immutable; corrections are new
  records.

The reasons are in the [decision records](docs/adr/README.md). A change to
one of these rules starts with a new decision record.

## Versions and releases

Versions follow the calendar: `YEAR.MONTH.N`, for example `2026.12.0`, the
first release of December 2026; `N` counts the releases of that month from
0. The month has no leading zero (`2027.1.0`), so the version stays valid
semantic versioning. A pre-release adds `-alpha.N` or `-beta.N`.

The version lives in the root `package.json` only (the workspace packages
are not published and stay `0.0.0`). `deploy/marie` passes it into the image
as `MARIE_VERSION`. A release is a signed-off commit that sets the version,
an annotated tag `v<version>` on `main` and a GitHub release with notes from
[CHANGELOG.md](CHANGELOG.md).

The app for macOS carries the version of MARIE and gets a new one only if
something under `macos/` changed since its last. It follows the GitHub
release: `macos/release.sh` on the tagged commit builds it and writes the
update feed, then the disk image goes into the release, and only then the
feed to `main` ([macos/README.md](macos/README.md), "Publishing").

## Before you open a pull request

```bash
pnpm check
```

Only one test run goes at a time on a machine, also over several worktrees: a
second one says `[test-lock] Another test run is going` and starts when the
first has ended. `MARIE_TEST_LOCK=off` runs without waiting.
