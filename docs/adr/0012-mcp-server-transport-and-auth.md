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

## As built (2026-12-25, a reason and an answer for approvals)

The owner could not check an agent's booking on the approval card: it showed
the entry lines only, not the bank movement or the receipt behind them, and
declining told the agent nothing.

- **What the entry rests on.** For `journal.post` and `journal.reverse` the
  card reads `journal.documents`, `receipt.get` and `invoice.get` and shows
  the movement with the bank's whole text, the document with its lines and,
  on a click, its file. An open posting also names what is missing. This is
  the state of now, read with the person's rights, not part of the stored
  preview; it warns and never blocks.
- **Why the agent asks.** Every tool of risk `book` or `irreversible` takes
  `approvalReason` (at most 500 characters) unless the command has a field of
  its own for it (`approvalReasonField` of the command definition). The MCP
  adapter takes it out of the arguments: it is no part of the command's
  input, is not booked and does not reach the audit log. It is optional, so
  an agent with an older tool list goes on working; the card says when it is
  missing.
- **What the person answers.** Declining takes an optional note. The agent
  reads it with `approval.status`, a tool without a scope that returns only
  what the calling grant itself sent (no input, no preview, not who decided).
- Migration 0120 adds `reason` (frozen like the input) and `decline_note`
  (only on a rejected action).

Limits: there is no way to approve several at once (the owner's decision);
the draft of a declined posting stays until someone discards it (until
[ADR-0074](0074-drafts-of-an-agent-wait-under-approvals.md)); the agent
is not told of a decision, it has to ask; a grant sees nothing of what an
earlier grant of the same program sent; `approval.status` gives no reason
for the four commands with a field of their own; the note is lost when the
page is left before declining; `receipt.book_owed_tax` shows its entry
without the receipt; no real agent has used either field yet.

Since the same day the movement stands behind a button "Kontobewegung" with
date, amount and counterparty beside it; it folds out everything the bank
sent and a link to the bank list (the owner asked for both). The receipt
stands below it, no longer beside it.

## As built (2026-12-29, the program and the model of an agent)

Every local program uses the one pre-registered client id, so each of them was
called "Local agent". The owner also wanted to see which model asks.

- **Program.** Every request of revision 2026-07-28 carries `clientInfo`. For
  the shared client id MARIE takes the name from there (the title, else a
  known technical name in words, else the name as sent) and names the grant
  after it. A client with a registration of its own keeps the name the person
  saw at the consent.
- **Two programs, one grant.** Programs connected from the same browser
  session share a grant, because the authorization server finds the grant by
  client id. The grant then lists its programs (at most five), and a request
  or a draft entry stores the one it came from.
- **Model.** MCP does not transmit it. The tools whose work can stand under
  "Freigaben" (risk `book` and `irreversible`, and those that leave a draft
  entry) take `agentModel`, which the MCP adapter takes out of the arguments
  like `approvalReason`. It is optional.
- Migration 0127: `agent_grant.programs`, `journal_entry.created_by_agent_program`
  and `created_by_agent_model` (frozen). A pending action holds both in
  `requested_by`.

Limits: both are statements of the agent, not checked, and no control rests on
them; an agent that is not told its model leaves it out or may name a wrong
one; the consent page still says "Local agent", because the name comes with the
first request; the model is not in the audit log, so a command that runs without
approval does not show it; an agent with an older tool list names no model until
it reads the list again; not yet tried with OpenCode, ChatGPT or a model on Ollama.
