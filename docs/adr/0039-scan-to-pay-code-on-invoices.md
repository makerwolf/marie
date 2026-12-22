# ADR-0039: Zahlen mit Code, a payment QR code on invoices

- Status: Accepted, built 2026-12-07
- Date: 2026-12-07
- Decided by: project owner (2026-12-07: an optional QR code on invoices
  that a banking app reads as a transfer; named "Zahlen mit Code" in the
  application and on the page, "Scan to pay" in English)

## Context

- Austrian and German banking apps read the "BCD" QR code of the European
  Payments Council (EPC069-12) and fill a SEPA credit transfer from it. In
  Austria it is printed with the mark "Zahlen mit Code".
- Source read: PSA Payment Services Austria, *Application of QR-Code for
  initiating of credit transfers*, version 3.0 of 2021-05-01 (file "QR-Code
  and BCD Definition 3_PSA", downloaded from zv.psa.at on 2026-12-07). The
  EPC document itself refused automated download (403) and was not read; the
  PSA document says it follows the EPC norm.
  - Elements, one per line (LF or CR LF, the same throughout, no line ending
    after the last filled element, empty elements stay as empty lines):
    `BCD`, version `002` (BIC may be empty), coding `1` (UTF-8), `SCT`, BIC
    (8 or 11), receiver name (max 70 characters), IBAN (max 34), amount
    (`EUR` followed by the amount, at most 999999999.99, no leading zeros,
    no trailing zeros, dot as decimal sign, e.g. `EUR184.6`), purpose code
    (4), structured reference (35) or text (140, exclusive with the
    reference), display note (70, shown to the payer, not forwarded).
  - At most 331 bytes; error correction level M; QR version at most 13.
  - Printing: module width 15 to 20 mil (0.38 to 0.51 mm); on invoices at
    the lower left or right corner of the page; a frame with rounded
    corners around it and the words "Zahlen mit Code" written from bottom
    to top on its right side, at least 7 pt, sans serif (section 5).
- The invoice page (`packages/einvoice/src/invoice-pdf.ts`) is a pure
  function of the issued snapshot: the same snapshot always gives the same
  bytes and hash. It prints a payment block with IBAN, BIC and the invoice
  number as payment reference (not on drafts, not on estimates).

## Decision

1. **Name.** The feature is *Zahlen mit Code* (English: *Scan to pay*,
   glossary), in the application and on the page, where it is the PSA mark
   (English invoices: "Scan to pay"). Code identifiers use `scanToPay`.
2. **Standard.** EPC/PSA BCD version 002, coding UTF-8, function SCT, BIC
   only when the profile has one.
3. **Which documents.** Only documents the customer is asked to pay:
   ordinary invoices, advance invoices, final invoices (the amount still
   to pay after the advances) and corrected invoices with the same number.
   Never estimates, cancellation documents or credit notes, and never when
   the amount to pay is 0 or less. Never on drafts (their payment block
   carries no reference either).
4. **Currency.** Euro only. For another currency no code is printed and the
   editor says why; issuing is not refused.
5. **Switch.** A setting of the organization (profile field, default off,
   can be switched on only with an IBAN) and a switch per invoice. A draft
   follows the setting until the person (or an agent, through an optional
   field of the invoice commands) switches it in that draft. On issue the
   value is frozen into the snapshot, so changing the setting later never
   changes the PDF of an issued invoice.
6. **Content.** Receiver: the account holder of the profile, else the
   organization's name, cut at 70 characters. Amount: the amount to pay as
   printed on the document. Remittance: the invoice number as unstructured
   text, the same as the printed payment reference; no RF creditor
   reference, because MARIE's bank matching looks for the number. No
   purpose code, no display note.
7. **No IBAN at issue.** If the draft wants the code but the profile has no
   IBAN when it is issued, the invoice is issued without the code and the
   preview says so beforehand.
8. **Where.** The PDF only (the mail carries the PDF; no code in the web
   view). Lower right corner of the last page, above the footer, with the
   PSA frame and mark. If the last page has no room, the page breaks as
   the payment block does today.

## Consequences

- A new field in the organization profile and one in the draft (null:
  follow the setting), and a frozen value in the issued snapshot.
- Issued invoices from before this ADR have no value in their snapshot and
  render without the code, as before.
- The QR encoder becomes a dependency of the PDF package.
- Not reviewed: whether every Austrian bank app reads a code with an empty
  BIC line; the EPC text itself.

## As built (2026-12-07)

- Payload and matrix: `packages/einvoice/src/scan-to-pay.ts`
  (`qrcode-generator`, byte mode with UTF-8 bytes, level M, version at most
  13); drawing in `invoice-pdf.ts`, module 0.4 mm, quiet zone of four
  modules inside the frame, mark 7 pt bold.
- Storage: `organization_profile.scan_to_pay` (default false, CHECK that an
  IBAN is set; the command answers `scan_to_pay_needs_iban`),
  `document.scan_to_pay` (null follows the profile), and
  `rendering.scanToPay` of the issued document: whether the page carries
  the code (migration 0062). `invoice.get` returns `scanToPay` and
  `scanToPayPrinted`.
- Checked by the main session: a rendered sample read back by the macOS QR
  detector (`BCD`, `002`, `1`, `SCT`, BIC, a receiver with umlauts, IBAN,
  `EUR1152`, empty purpose and reference lines, the number).
- Limits: never scanned with a real banking app; no e2e test; a reopened
  invoice takes the draft's choice and the current setting when it is
  issued again; the draft preview shows a hint, not the code.

## As built (2026-12-22, bank details checked)

- `organization_profile.set` refuses an IBAN with a wrong shape or wrong check digits (`iban_invalid`) and a BIC that
  is not 8 or 11 characters with a country at places 5 and 6 (`bic_invalid`). Before, only the length was checked, so a
  typing error reached every invoice and its code. Both are stored as typed.
- The text of EPC069-12 version 3.0 was read (2026-12-22): the payload follows it; its own example writes `EUR12.3`,
  and the BIC may be empty in version 002 within the EEA.
- First scan with a banking app (George, 2026-12-22): an error without a reason, scanned with the very account that
  receives the money. That this is the cause is likely, not proven: a scan with another account is open.
- Limits: a wrong value stored before is not reported until the company data are saved again; nothing compares the BIC
  with the IBAN; issued invoices keep their frozen bank details.
