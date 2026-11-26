# ADR-0019: Issued invoices can be reopened under a policy; every version is kept

- Status: Accepted
- Date: 2026-11-26
- Decided by: project owner

## Context

[ADR-0010](0010-immutability-and-audit-log.md) made issued documents
immutable: a mistake found a minute after issuing can only be fixed by a
cancellation document and a new invoice. The owner's first use showed that
this is stricter than daily work needs, and that other products allow
editing with a warning.

What the sources say (REQUIREMENTS_AT 6.5, 6.7, 7.1; spike 0024):

- § 131 BAO does not forbid changes; it forbids changes after which the
  original content can no longer be established, and asks that later changes
  be logged where records are kept electronically.
- § 11 Abs 12 UStG: tax shown on an invoice is owed until the invoice is
  corrected towards the recipient. What counts is the document the customer
  holds.
- § 11 Abs 2 UStG: a copy of the issued invoice is kept for seven years.

No provision was found that forbids changing an invoice that has not reached
anyone. The decisive moment is when the invoice leaves the business, not when
its PDF is produced. Whether the middle and the lenient policy below are
acceptable to the tax authority has not been confirmed by a tax advisor.

## Decision

1. **Nothing is ever overwritten.** Reopening an issued invoice creates a new
   revision. Every earlier revision stays stored with its frozen content and
   its PDF, marked as superseded, with who reopened it, when and why. This
   replaces rule 1 of ADR-0010 for issued invoices only; journal entries,
   files, bank records and filings stay immutable as before.
2. **The number stays.** A reopened invoice keeps its number through all
   revisions; no number is released or reused, and none is skipped.
3. **The organization chooses how strict MARIE is:**
   - `strict`: issued invoices cannot be reopened. Corrections are made by a
     cancellation document and a new invoice (the behaviour so far).
   - `until_released` (default): an invoice can be reopened as long as it has
     not left MARIE. It has left MARIE when its PDF or structured file was
     downloaded or exported by a person, fetched by an agent, or sent.
     Looking at it inside the application does not count.
   - `with_warning`: an invoice can also be reopened after it has left MARIE,
     after a warning that the recipient may hold another version, and with a
     mandatory reason. The next revision states on the document that it
     replaces the version of the earlier date.
4. **Limits that hold under every policy:** no reopening while payments are
   recorded against the invoice, after it was cancelled, or when it is itself
   a cancellation document. An agent can never reopen without a human's
   approval.
5. **Every change and every export is logged, under every policy:** the
   audit log records issue, reopen (with reason and policy in force), each
   re-issue and each policy change; the access log records every download,
   export and agent fetch of a document file, separately from views inside
   the application. The policy cannot switch this off.
6. Changing the policy is itself an audited command that an agent cannot
   execute without approval. It applies from then on and does not rewrite
   what happened under the earlier policy.

## Consequences

- The common case, a typo noticed right after issuing, is fixed in place.
- "Has left MARIE" is known from the access log, so the distinction between
  viewing and downloading must be reliable in the server, not in the browser.
- Under `with_warning` the business can hold a version that differs from the
  one the customer received. MARIE keeps both and marks the new one; making
  sure the customer gets the corrected invoice stays the user's duty, and the
  screen says so.
- The stored copy of an invoice is the set of its revisions. Exports for the
  tax advisor and the complete export include all of them.
- The wording printed on a replacing revision and the admissibility of the
  two non-strict policies go to the tax advisor
  ([TAX_ADVISOR_QUESTIONS.md](../TAX_ADVISOR_QUESTIONS.md)).

## Alternatives considered

- **Keep strict immutability only:** simplest and safest; forces a
  cancellation pair for every typo and pushes users to tools that edit
  silently.
- **Edit in place with a warning, as other products do:** convenient; whether
  the earlier version stays provable depends on the product. Here it always
  does.
- **Lock at "sent" set by hand:** relies on the user to mark the moment; the
  access log already knows it.
