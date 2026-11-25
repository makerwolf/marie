# Spike 0001: Hybrid invoice (PDF/A-3 with EN 16931 XML) from TypeScript

- Date: 2026-11-25
- Question (ROADMAP Phase 0, ADR-0015 spike 1): can the TypeScript stack
  produce a ZUGFeRD/Factur-X invoice that passes official validation, or does
  invoice writing have to move into the JVM formats service?
- **Result: yes.** Three sample invoices pass validation. Writing stays in
  TypeScript.

## What was built

Package `packages/einvoice`:

- `model.ts`: the part of the EN 16931 model MARIE writes, with totals
  computed in integer minor units (tax per VAT category on summed lines).
- `cii.ts`: writer for UN/CEFACT Cross Industry Invoice XML, profile
  EN 16931 (`urn:cen.eu:en16931:2017`). Hand-written, no XML library.
- `pdf.ts`: PDF/A-3b with pdfkit, embedded fonts (Inter, OFL-1.1), the XML
  attached as `factur-x.xml` with relationship `Alternative`, and the
  Factur-X XMP extension schema.
- `samples/invoices.ts`: three made-up invoices.
- `scripts/validate.ts`: renders the samples and runs the validator.

## How it was validated

Mustang CLI 2.26.0 (Apache-2.0), downloaded from the project's GitHub
releases into `.tools/` (ignored by git), run with Java 17:

```bash
pnpm build
```

```bash
pnpm --filter @marie/einvoice validate
```

Mustang checks the PDF with veraPDF (flavour 3b) and the XML against the
Factur-X EN 16931 Schematron (rule set `ZF_250`).

| Sample | PDF/A-3b | EN 16931 rules |
|---|---|---|
| Domestic invoice, 20 % VAT, two lines | compliant, 2310 assertions, none failed | valid |
| Service to an EU business, reverse charge (category AE) | compliant | valid |
| Small business without VAT ID (category E) | compliant, 1926 assertions, none failed | valid |

The only messages left are three notices from the German XRechnung rule set
(business process, XRechnung identifier, seller contact). They do not apply
to the EN 16931 profile and do not affect validity.

## Findings

1. **pdfkit is enough.** Version 0.21 writes PDF/A-3b, attachments with
   `AFRelationship` and custom XMP. Its type definitions lack the
   `relationship` option and `appendXML`; both are used through a cast.
2. **A seller without VAT ID needs two other identifiers.** EN 16931 rule
   BR-E-02 requires a VAT ID or a tax registration number (BT-32) for exempt
   invoices, and BR-CO-26 requires a seller identifier (BT-29), a legal
   registration number or a VAT ID. An Austrian small business usually has no
   VAT ID, so MARIE must ask such users for their tax number and write it as
   BT-32 and, unless a company register number exists, as BT-29. This goes
   into the Austrian module's invoice rules and the organization settings.
3. **Reverse charge and exemption need a reason text** (BT-120) per VAT
   category; the writer refuses to produce an invoice without it.
4. **The licence check had a gap.** It listed only the root package's
   dependencies. It now runs recursively and covers all workspace packages
   (56 packages instead of 40). OFL-1.1 was added to the allow list for
   fonts.

## Not covered

- Only the three samples were validated; allowances and charges, several VAT
  rates in one invoice, credit notes, foreign currency, long invoices with
  page breaks, and the Factur-X profile `EXTENDED` are untested.
- Validation needs Java and is not part of `pnpm check` or CI yet.
- No second validator was used (for example the KoSIT validator or veraPDF
  on its own).
- Reading e-invoices (the receipt side) is a separate task.
- The PDF layout is a plain placeholder: no logo, no page numbers, no
  footer with company details, not accessible (untagged).
- The PDF is declared as `de-AT` regardless of the invoice language.

## Consequences

- ADR-0015 stands: the JVM formats service is not needed for writing
  invoices. It is still planned for validating and reading incoming
  e-invoices and for EBICS.
- Next for this package: validation in CI (Java in the CI image), an invoice
  with mixed VAT rates and one credit note as further samples, and the
  mapping from MARIE's `document` entity to this model.
