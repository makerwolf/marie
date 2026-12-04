# 0029: Company logo and sending documents by e-mail

- Date: 2026-11-28
- Branches `feat/logo` and `feat/mail`, on top of the estimates (0028).

## 1. Logo

| Question | Decision | Why |
|---|---|---|
| Where it lives | A stored file (write-once store) named by the organization profile (`logoFileId`, migration 0015) | Profile versions are immutable and frozen into every issued document, so a document keeps the logo of its day |
| Formats | PNG or JPEG, decided from the content, at most 1 MB; no CMYK JPEG | Browsers and PDF viewers disagree on CMYK; the file is read for every rendered page |
| On the page | Top left of the first page, fitted into 60 mm × 20 mm. It replaces the large letterhead name | Below the box there is too little room before the address window. The legal name stays in the sender line above the recipient and in the footer |
| Without a logo | The page is byte-identical to before (two hashes pinned in the PDF test) | Issued documents must render the same |
| Reading it | `GET /api/organization/logo/<fileId>`, signed-in members only, no access-log row | A logo is not a document; only files some profile version names are served |

Open: the placement was checked by the automated PDF test only, not by eye on a real logo; a choice of position or size.

## 2. E-mail

| Question | Decision | Why |
|---|---|---|
| Where the mail server is configured | Per organization, in the application (`mail_settings`, migration 0016), by owners only; never by agents | Self-hosted and tenant-ready: each organization sends from its own address |
| The password | Sealed with the installation's secret box (AES-256-GCM, bound to the organization); never returned, never in the audit log | Same handling as TOTP secrets |
| Transport | SMTP through `nodemailer` behind a `MailSender` port; TLS or STARTTLS with certificate checks; no encryption only for a local server | The invoicing package stays free of adapters |
| What is sent | Plain text with the stored PDF of the current revision attached; subject and text proposed per document type and language, editable per send | The PDF is the document; the hybrid invoice carries its data inside |
| What is recorded | `document_delivery` (append-only: recipients, subject, text, revision, message id, who, when) and a file access entry of kind `send` | A sent invoice has left MARIE (ADR-0019): under `until_released` it cannot be reopened any more |
| Order of steps | Record first, send last, in one unit of work: a failed send rolls everything back | Nothing is recorded as sent that was not accepted by the mail server |
| Warnings | An invoice to a contact without recorded consent to electronic invoices (acknowledge to send); an expired or declined estimate | [REQUIREMENTS_AT.md](../REQUIREMENTS_AT.md): an electronic invoice needs the recipient's agreement. The wording is not reviewed |
| Agents | `documents:send` is `irreversible`: an agent's send waits for a person, with a preview of recipients, subject, text and attachment | Sending is outward-facing and cannot be taken back |
| Tests | `MARIE_MAIL_CAPTURE_DIR`: messages are written as `.eml` files and nothing connects | End-to-end tests without a mail server |

Known limits:
- If the database commit fails after the mail server accepted the message, the mail is out and no delivery is recorded
  (rare; an outbox would close the gap).
- The database transaction stays open while the mail is handed over (at most about 20 seconds per step). Since 2026-12-04 the whole send ends after 45 seconds at the latest (the connection is closed; a server that answers byte by byte no longer holds it on), and at most 3 such calls run at once in the process (`packages/server/src/external-calls.ts`; a fourth fails at once with a plain error, `document.send` then answers `mail_failed`). A send cut by the deadline may still have reached the recipient: MARIE records nothing, the text says so.
- The consent warning's country-specific wording sits in the neutral invoicing package; it belongs in the country module
  (needs a `country-api` addition).
- No HTML mail, no templates the organization can edit, no bounce handling, no sending of several documents at once.
