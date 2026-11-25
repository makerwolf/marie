# ADR-0012: MCP server: Streamable HTTP and OAuth

- Status: Accepted
- Date: 2026-11-24
- Decided by: project owner (accepted 2026-11-25)

## Context

MARIE must be fully operable by agents with fine-grained permissions, human
confirmation for booking-relevant actions and a complete audit log. The MCP
specification's current revision is 2026-07-28, which made the protocol
stateless and deprecated Dynamic Client Registration. The specification
leaves human confirmation and audit logging to implementers. Sources:
[AI.md, section 1](../AI.md#1-mcp-state-of-the-specification).

## Decision

1. **Transport:** Streamable HTTP per revision 2026-07-28 on the MARIE
   server. A thin stdio bridge forwards to it for local hosts. Support for
   older revisions is added only when a host that users need requires it.
2. **Authorization:** MARIE is an OAuth 2.1 resource server as the
   specification requires, and ships an embedded authorization server for
   self-hosting. The token validation side is written against standard
   metadata so an external identity provider can replace the embedded one.
3. **Client registration:** pre-registered clients and Client ID Metadata
   Documents; Dynamic Client Registration as an optional, off-by-default
   fallback.
4. **Permissions:** scopes per area and level; tool lists filtered by token;
   step-up challenges for missing scopes. Enforcement is server-side only;
   tool annotations are informational.
5. **Confirmation:** server-side propose-and-confirm with MARIE's own review
   UI. Elicitation is an optional shortcut to that UI, never the mechanism.
6. **Not grantable to agents in the MVP:** submitting filings, changing
   settings, users or grants.

## Consequences

- An embedded authorization server is security-critical code. It must use a
  maintained library, not a hand-written protocol implementation, and gets
  its own tests and review.
- Self-hosters who want to connect cloud-hosted agent products must expose
  MARIE over HTTPS; the documentation must explain this and the local
  alternative.
- The confirmation flow works with every host, at the price of the human
  switching to MARIE (or a notification) to approve.
- The specification is still moving (registration mechanism is an IETF
  draft; hosts migrate to 2026-07-28 at different speeds). An interop test
  against the hosts we care about is part of the MVP's definition of done.

## Alternatives considered

- **stdio only:** simplest and needs no OAuth, but excludes remote hosts and
  per-user permissions.
- **External identity provider required (e.g. Keycloak):** less security
  code in MARIE, but a second service for every self-hoster.
- **Rely on host confirmation prompts and annotations:** the specification
  says these are hints and recommendations; not a control.
- **Static API keys for agents:** easy, but no standard client support, no
  scoped consent, weaker audit attribution. Kept only for the stdio bridge
  as scoped personal access tokens.
