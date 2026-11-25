# Spike 0002: MCP server over Streamable HTTP (revision 2026-07-28)

- Date: 2026-11-25
- Question (ROADMAP Phase 0, ADR-0015 spike 3): can MARIE expose its command
  layer as an MCP server according to the current specification revision,
  with scopes and the confirmation gate enforced on the server?
- **Result: yes for the server side, verified with the SDK's own client and
  the MCP Inspector. Not yet tested with a real host, and there is no OAuth
  authorization server yet.** The spike is therefore half done.

Research details, sources and the comparison of authorization-server
libraries are in [0002-mcp-server-notes.md](0002-mcp-server-notes.md). The
implementation and the research were done by a delegated agent and reviewed
and re-run in the main session.

## What was built

Package `packages/mcp-server`:

- `tools.ts`: one MCP tool per command the caller's scopes allow, generated
  from the command registry (name, description, JSON Schemas from the zod
  schemas, annotations from the risk class).
- `http.ts`: the endpoint on Node's `http`: POST only, `Origin` and `Host`
  checks, bearer token gate with the 401 challenge, Protected Resource
  Metadata (RFC 9728), and a 403 `insufficient_scope` challenge when a tool
  outside the token's scopes is called.
- `auth.ts`: the seam to token storage. The package receives an
  `authenticate(token)` function and knows nothing about how tokens are
  issued.
- `demo/`: a demo server with toy commands and tokens from environment
  variables.

SDK: `@modelcontextprotocol/server` 2.4.0 and `@modelcontextprotocol/node`
2.1.2 (Apache-2.0). The package `@modelcontextprotocol/sdk` is the old 1.x
line and is not used.

## Verified by running

`pnpm check` passes with 54 tests, 22 of them for this package, using the
SDK's client over real HTTP:

| Behaviour | Result |
|---|---|
| A read-only token sees only read tools; a write token sees all | pass |
| A draft command runs and is audited as actor `agent`, channel `mcp`, with the grant | pass |
| A booking command returns "confirmation required" and does not run; it runs after the granting user approves, and the audit entry names the approver | pass |
| An irreversible command needs confirmation even if listed for auto-approval | pass |
| Invalid input is returned as a tool error | pass |
| No token, unknown token, expired token, token for another audience: 401 with `resource_metadata` | pass |
| Tool outside the token's scopes: 403 `insufficient_scope` naming the scope | pass |
| Foreign `Origin`: 403. GET or DELETE: 405 | pass |
| Protected Resource Metadata at both well-known paths | pass |

Checked again by hand against the demo server with `curl` (401 challenge,
metadata document, 405, 403, and the refusal of a 2025-style `initialize`).

## Findings

1. **The stateless revision fits the command layer well.** The SDK builds a
   server instance per request, so the tool list simply depends on the token.
2. **"Confirmation required" has to be part of every tool's output schema.**
   The SDK validates structured results against the advertised schema, so
   each tool declares "own result or confirmation notice". The notice is a
   normal result, not an error, so that an agent reads it as "wait for a
   human".
3. **The endpoint speaks 2026-07-28 only.** A client that opens with the
   2025 handshake gets error -32022 with the supported version. The MCP
   Inspector needs an explicit setting to connect. Whether Claude Code and
   other hosts connect without changes is the open question of this spike.
4. **Protected Resource Metadata is written by hand**, because the SDK's
   helper mirrors a complete authorization-server document and MARIE needs a
   configurable list of authorization servers.
5. **Gaps found in the core:** a pending action carries no preview of its
   effect yet, and pending actions cannot be listed. Both are needed for the
   review screen and for the `actions.get` and `actions.list` tools. A
   `CommandRegistry.list()` was added during review.

## Not covered

- **No real host was tested.** Claude Code and a client for Ollama-served
  models are the targets (docs/AI.md 2.2).
- **No OAuth flow.** Tokens in tests and in the demo are static fake values.
  The embedded authorization server (ADR-0012) is the next piece; candidates
  are compared in the notes, from documentation only.
- No support for clients on older revisions, no stdio bridge, no
  long-running tasks, no elicitation.
- The research on SDK behaviour was partly taken from running the SDK, not
  from re-reading the specification's transport page.

## Try it with Claude Code

Build, then start the demo with two fresh tokens:

```bash
pnpm build
```

```bash
cd packages/mcp-server && export MARIE_DEMO_READ_TOKEN=$(uuidgen) MARIE_DEMO_WRITE_TOKEN=$(uuidgen) && echo "write token: $MARIE_DEMO_WRITE_TOKEN" && pnpm demo
```

In a second terminal, register the server with the write token printed above:

```bash
claude mcp add --transport http marie-demo http://127.0.0.1:3917/mcp --header "Authorization: Bearer <write token>"
```

Then ask Claude Code to list the demo notes, add one, and post one. Posting
must come back as "needs approval"; `GET http://127.0.0.1:3917/demo/audit`
shows what was executed. If the connection fails with error -32022, the host
still speaks an older revision; note the Claude Code version and the error.

## Consequences

- ADR-0012 stands. The adapter stays a thin package over the command layer.
- Next: (1) the interop test with Claude Code, (2) the embedded OAuth
  authorization server, (3) preview and listing of pending actions in the
  core.
