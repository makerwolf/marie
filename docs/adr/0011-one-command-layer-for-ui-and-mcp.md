# ADR-0011: One command layer for UI, API and MCP

- Status: Accepted
- Date: 2026-11-24
- Decided by: project owner (accepted 2026-11-25)

## Context

Agents must use the same domain logic as the user interface, with no parallel
implementation. Permissions, confirmation and audit logging must apply equally
to every channel.

## Decision

All behaviour is exposed as **commands** (state-changing) and **queries**
(read-only) in an application layer. Each has a name, a typed input and output
schema, a required permission scope, a risk class, and (for commands) an
inverse. The HTTP API used by the web and mobile clients, the MCP tools, the
mail intake and background jobs are thin adapters that call these commands.
MCP tool definitions are generated from the command registry.

Risk classes:

| Class | Meaning | Agent behaviour |
|---|---|---|
| `read` | no state change | allowed with read scope |
| `draft` | creates or edits drafts, uploads, suggestions | allowed with write scope |
| `book` | posts entries, matches payments, issues documents | needs human confirmation unless the user relaxed the policy for this grant |
| `irreversible` | assigns legal numbers, submits filings, deletes after retention | always needs human confirmation |

## Consequences

- A feature is not done until its command exists; the UI cannot bypass the
  layer. This is enforced by keeping database access out of the adapters.
- Authorization, validation, audit logging and the confirmation gate are
  implemented once, as a pipeline around command execution.
- The same schemas produce the API types for the clients, the MCP tool
  schemas and the documentation.
- Command granularity must be designed for humans and agents alike: coarse
  enough to be meaningful ("issue invoice"), fine enough to be previewable.

## Alternatives considered

- **MCP server as a client of the REST API:** works, but permission, risk and
  inverse metadata would be duplicated, and the two surfaces drift.
- **Separate agent logic:** explicitly ruled out by the project brief.
