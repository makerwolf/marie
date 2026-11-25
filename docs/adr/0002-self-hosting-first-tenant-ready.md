# ADR-0002: Self-hosting first, tenant-ready from day one

- Status: Accepted
- Date: 2026-11-24
- Decided by: project owner

## Context

A hosted service lowers the entry barrier but brings operation, data-processing
agreements, liability and billing. Self-hosting only would close the door on a
hosted offer later.

## Decision

The MVP is distributed for self-hosting only. The architecture is
multi-tenant-capable from the first migration, so a hosted offer can be added
later without restructuring data.

## Consequences

- Every business table carries an `organization_id`; every query is scoped by
  it, and the database enforces the scope (row-level security), not only the
  application code.
- A self-hosted instance is simply an instance with one or a few
  organizations. There is no separate single-tenant code path.
- Users and organizations are separate concepts (one user can belong to
  several organizations, e.g. a tax advisor).
- Files are stored per organization behind a storage interface (local disk or
  S3-compatible).
- Secrets belonging to an organization (EBICS keys, AI provider keys, mail
  credentials) are encrypted per organization.
- Not in the MVP: billing, sign-up flows, quotas, an operator console. They
  must be addable as separate modules.

## Alternatives considered

- **Self-hosting only:** least work, but retrofitting tenancy later touches
  every table and query.
- **Hosted and self-hosted from the start:** lowest barrier for users, but
  the operational and legal load arrives before the product is proven.
