# ADR-0010: Immutable documents and entries, append-only audit log

- Status: Accepted
- Date: 2026-11-24
- Decided by: project owner (accepted 2026-11-25)

## Context

Bookkeeping records must stay traceable: what was recorded originally and what
was changed later must remain visible (legal basis and sources in
[REQUIREMENTS_AT.md](../REQUIREMENTS_AT.md)). In addition, agents will act in
the system, and their actions must be explainable and reversible.

## Decision

1. Issued documents, posted journal entries, imported bank transactions and
   stored files are immutable. The database rejects updates and deletes on
   them (triggers or permissions), not just the application.
2. Corrections are new records: cancellation documents, reversal entries,
   replacement receipts. "Undo" in the UI and for agents is implemented as
   these compensating records.
3. Every command writes one `audit_event` in the same transaction as its
   effect. Events are append-only and hash-chained per organization.
4. Drafts are freely editable and are not subject to rule 1.

## Consequences

- "Reversible" has a precise meaning: every state-changing command declares
  its inverse command. Commands without an inverse (issuing an invoice
  number, submitting a filing) are flagged irreversible and always need human
  confirmation when requested by an agent.
- The hash chain gives tamper evidence, not tamper proof; a self-hoster with
  database access can rebuild it. Optional external anchoring (exporting the
  latest hash) is possible later.
- Personal-data deletion requests are answered by restriction and by deletion
  after the retention period, not by editing history. This needs a documented
  process.
- Storage grows monotonically; that is accepted.

## Alternatives considered

- **Mutable rows with a change-history table:** easier editing, but the
  guarantee depends on every code path remembering to write history.
- **Full event sourcing:** strongest guarantee, but a large complexity cost
  for queries, migrations and contributors.

## Amended

[ADR-0019](0019-reopening-issued-invoices.md) (2026-11-26) replaces rule 1
for issued invoices: they can be reopened under a policy chosen by the
organization, and every revision is kept. Everything else here stands.

