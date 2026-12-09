# Spike 0002: MCP server over Streamable HTTP (revision 2026-07-28)

Date: 2026-11-25. Branch `spike/mcp-server`. Nothing committed.

Question: can MARIE expose its command layer as an MCP server over Streamable
HTTP according to the current MCP revision (2026-07-28, stateless), with the
official TypeScript SDK, with server-side enforcement of scopes and the
confirmation gate?

Answer: yes, for everything in the spike's scope. Details, sources and the
gaps follow. "Run" means I executed it; "read" means I only read it.

## 1. Research

### 1.1 Packages (run: `npm view`, `npm search`; read: package READMEs)

`npm view @modelcontextprotocol/sdk version` returns 1.32.2 (v1 line, tag
`latest`). The v2 line is split into scoped packages. All are Apache-2.0,
Node >= 20 (source: `npm view <pkg> version license engines`, 2026-11-25).

| Package | Version | Role |
|---|---|---|
| `@modelcontextprotocol/server` | 2.4.0 (2026-10-23) | `McpServer`, `createMcpHandler`, bearer auth, metadata and Origin/Host helpers. Depends on `zod ^4.2`, `@modelcontextprotocol/core`. |
| `@modelcontextprotocol/client` | 2.4.0 | `Client`, `StreamableHTTPClientTransport`, OAuth client. Depends on `jose`, `eventsource`, `pkce-challenge`, `cross-spawn`. |
| `@modelcontextprotocol/core` | 2.4.0 | zod schema constants only (transitive). |
| `@modelcontextprotocol/node` | 2.1.2 | `toNodeHandler`, `toWebRequest`, Node `Host`/`Origin` guards. Depends on `hono` and `@hono/node-server` (both MIT). |
| `@modelcontextprotocol/express`, `/hono`, `/fastify` | 2.0.2 (express, hono) | framework app factories; not used. |
| `@modelcontextprotocol/server-legacy` | 2.4.0 | frozen v1 authorization-server helpers (`/auth`); not used. |

The server README states: "This is v2 of the MCP TypeScript SDK, the stable
release line, implementing the 2026-07-28 MCP spec"
(`node_modules/@modelcontextprotocol/server/README.md`, installed 2.4.0).
The v2 line therefore matches `docs/AI.md` 1.5.

Chosen: `server` 2.4.0, `node` 2.1.2 (runtime), `client` 2.4.0 (tests only),
all pinned exactly because the specification and the SDK are still moving.
The licence check passes (72 packages).

Why `@modelcontextprotocol/node` and not a framework: the serving guide
shows plain `node:http` with `toNodeHandler` (source below). It pulls in
`hono` as a dependency, but no framework appears in MARIE's code. Writing the
Node-to-web-`Request` conversion ourselves would be the alternative.

### 1.2 Server API (read docs, run probes)

Sources: <https://ts.sdk.modelcontextprotocol.io/v2/serving/http>,
<https://ts.sdk.modelcontextprotocol.io/v2/servers/tools>,
<https://ts.sdk.modelcontextprotocol.io/v2/serving/authorization>,
<https://ts.sdk.modelcontextprotocol.io/v2/testing>, and the `.d.mts` files
in the installed packages.

- **Handler:** `createMcpHandler(factory, options)` returns
  `{ fetch, close, notify, bus }`. `fetch` is web-standard
  `(Request, { authInfo, parsedBody }) => Promise<Response>`. The factory is
  called once per HTTP request and receives `{ era, authInfo, requestInfo }`.
  `legacy: 'reject'` makes the endpoint modern-only; the default
  (`'stateless'`) also answers 2025-era requests (run: a request without the
  2026 envelope got 200 with the default and 400 `-32022` with `'reject'`).
- **Node:** `toNodeHandler({ fetch })` from `@modelcontextprotocol/node`
  wraps any fetch-shaped handler (also a hand-written one) for `http.createServer`.
- **Tools:** `server.registerTool(name, { description, inputSchema,
  outputSchema, annotations, scopeChallenge }, cb)`. Schemas are "standard
  schema with JSON" objects: zod 4 objects, or `fromJsonSchema(jsonSchema)`.
  The result may carry `structuredContent`. The SDK validates arguments
  before the callback (failure: normal result with `isError: true`) and
  validates `structuredContent` against `outputSchema` at runtime (run: a
  returned value of the wrong shape became an `isError` result "Output
  validation error").
- **Caller-dependent tool list:** the per-request factory receives
  `authInfo`, so it registers only the tools the caller may use (docs,
  "Filtering tools per caller"; run: read-only token sees one tool). A
  disabled tool answers a call with protocol error "Tool ... disabled" before
  any `scopeChallenge` runs (run).
- **Auth info in handlers:** `ctx.http.authInfo` in tool callbacks, or the
  factory argument.
- **Header checks (run, via raw POSTs):** with `legacy: 'reject'` the SDK
  answers 400 `-32020` when `Mcp-Method` or `Mcp-Name` disagree with the body
  or `Mcp-Name` is missing, and 400 `-32022` when no protocol version is
  named. GET and DELETE are answered 405 by the handler (probe with the
  default `legacy`). The SDK does not validate `Origin` or `Host`
  ("The handler validates neither", serving guide).
- **Transport behaviour:** responses are JSON by default; SSE only when a
  tool emits a notification first. No sessions, no `initialize`: the client
  sends `server/discover` first (run: server saw
  `POST ... server/discover`, then `tools/list`).

### 1.3 OAuth resource-server support in the SDK (read docs, run)

All exported from `@modelcontextprotocol/server` (`index.d.mts`):

| Need | SDK piece | Used? |
|---|---|---|
| Bearer verification | `requireBearerAuth({ verifier, requiredScopes?, resourceMetadataUrl?, expectedResource? })` returns `AuthInfo` or a ready `Response`; verifier = `{ verifyAccessToken(token) }`, throw `OAuthError(InvalidToken)` to reject; `expiresAt` is mandatory; `expectedResource` compares `AuthInfo.resource` (audience) | yes |
| 401 challenge | built into the gate: `WWW-Authenticate: Bearer error="invalid_token", ..., resource_metadata="..."` (run) | yes |
| 403 `insufficient_scope` | `bearerAuthChallengeResponse(new OAuthError(InsufficientScope, ...), { requiredScopes, resourceMetadataUrl })` | yes |
| Per-tool scope check | `scopeChallenge` on `registerTool`, `requireScopes(...)` | no (see 3.4) |
| PRM URL | `getOAuthProtectedResourceMetadataUrl(url)` | yes |
| PRM document | `oauthMetadataResponse(request, { oauthMetadata, resourceServerUrl, scopesSupported })` | no (see 3.5) |
| Origin / Host | `originValidationResponse(req, hostnames)`, `hostHeaderValidationResponse(req, hostnames)`, `localhostAllowedOrigins()` | yes |

The SDK never issues tokens. The serving guide says: "Use a dedicated
identity provider for new servers" and names no library.

### 1.4 Client in the same SDK (run)

`@modelcontextprotocol/client`: `new Client(info, { versionNegotiation: {
mode: 'auto' } })`, `new StreamableHTTPClientTransport(url, { requestInit:
{ headers: { Authorization } } })`, `await client.connect(transport)`,
`client.listTools()`, `client.callTool({ name, arguments })`. A
transport-level `fetch` option routes to an in-process handler
(testing guide). I used real HTTP on an ephemeral port instead, as asked.
Without `versionNegotiation` the v2 client defaults to the 2025-era
`initialize` handshake (this is also the Inspector CLI default, see 3.3).

### 1.5 Candidates for the embedded OAuth 2.1 authorization server (research only)

Dates are the npm publish time of the latest version on 2026-11-25. "Not
stated" means the page I read did not say; it does not mean unsupported.

| Package | Licence | Latest release | Auth code + PKCE | RFC 8414 metadata | RFC 8707 resource / audience | Refresh rotation | CIMD | DCR (RFC 7591) | Assessment |
|---|---|---|---|---|---|---|---|---|---|
| `oidc-provider` 9.15.1 | MIT | 2026-11-20 | yes (RFC 7636, policy configurable) | yes | yes (`features.resourceIndicators`; its default `getResourceServerInfo` is a placeholder to replace) | yes (`rotateRefreshToken`: reuse of a consumed token revokes the grant) | experimental (draft-03) | yes, plus RFC 7592 | Most complete and heavily certified (OpenID, FAPI); Koa-based, mounts via `provider.callback()`; needs storage adapter and own login/consent UI. Best fit on paper. |
| `better-auth` + `@better-auth/oauth-provider` 1.7.28 | MIT | 2026-11-24 | yes, S256 only, required | yes | yes (JWT access tokens when a resource is named and the JWT plugin is on) | yes (with `offline_access`) | yes | yes | Full auth framework with users and database; MARIE would adopt its user model and migrations. It has an MCP plugin. Heavier commitment than a library. |
| `@cloudflare/workers-oauth-provider` 1.3.0 | MIT | 2026-11-23 | yes | yes | yes | not stated | yes (flag) | yes | Built for Cloudflare Workers with KV; not usable for self-hosting on Node. |
| `@node-oauth/oauth2-server` 5.3.1 | MIT | 2026-10-13 | PKCE "supported" (S256 not stated) | not stated | not stated | not stated | not stated | not stated | Generic model-based OAuth 2.0 toolkit; MARIE would build the MCP-specific parts itself. |
| `@modelcontextprotocol/server-legacy` (`/auth`) 2.4.0 | Apache-2.0 | 2026-10-23 | v1 helpers | v1 helpers | not examined | not examined | not examined | not examined | "Frozen" v1 helpers per the serving guide; not examined further, not recommended for new work. |
| `jose` 6.2.18, `oauth4webapi` 3.8.9 | MIT | 2026-11-18 / 2026-11-20 | primitives / client side | n/a | n/a | n/a | n/a | n/a | Building blocks (JWT, client), not an authorization server. Relevant for token verification. |

Sources: `npm view` for licence and dates; <https://github.com/panva/node-oidc-provider>
README and `docs/README.md` (sections `features.resourceIndicators`,
`features.clientIdMetadataDocument`, `rotateRefreshToken`, `pkce`);
<https://better-auth.com/docs/plugins/oauth-provider>;
<https://github.com/cloudflare/workers-oauth-provider>;
<https://github.com/node-oauth/node-oauth2-server>. I did not install or run
any of them. Not examined: Keycloak, Ory Hydra, Authentik (external servers,
excluded by ADR-0012's "embedded" requirement), `@openauthjs/openauth` (last
release 2025-03-22, no licence field in the registry).

### 1.6 Specification points (read)

From <https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization>:
the server must publish Protected Resource Metadata (RFC 9728), answer 401
for missing or invalid tokens, validate the token audience (RFC 8707), and
should answer a missing scope at runtime with 403, `WWW-Authenticate: Bearer
error="insufficient_scope", scope="...", resource_metadata="..."`. CIMD is
SHOULD, DCR is MAY and deprecated. From the transports page: protocol
metadata travels in the body, Streamable HTTP mirrors it into headers. I did
not fetch the Streamable HTTP binding page itself; the header and 405/403
rules in section 1.2 above are what the SDK does (run) and what
`docs/AI.md` 1.2 says (read).

## 2. What was built

Package `packages/mcp-server` (`@marie/mcp-server`), wired into the root
`tsconfig.json`. Layout follows `einvoice` (`rootDir: "."`, output in
`dist/src` and `dist/demo`).

- `src/auth.ts`: `McpAuthInfo` (actor, organization, client, expiry,
  audience) and `Authenticate`. Adapts to the SDK's verifier. The package
  does not know how tokens are stored.
- `src/tools.ts`: builds an `McpServer` per request. One tool per command in
  `registry.listFor(scopes)`. Input schema from `z.toJSONSchema(input, { io:
  'input' })`, output schema from `io: 'output'` combined with the
  confirmation notice, annotations by risk class. `tools/call` calls
  `executor.execute(name, args, { channel: 'mcp', ... })` and maps the result.
- `src/http.ts`: `createMarieMcpEndpoint(options)` returns `{ fetch,
  listener, close }`. Order: PRM routes, path check (404), `Host` check
  (optional), `Origin` check (403), method (405 with `Allow: POST`), bearer
  gate (401), step-up check (403), then the SDK handler.
- `demo/notes.ts`, `demo/server.ts`: demo, `pnpm --filter @marie/mcp-server
  demo` after a build. Port 3917 on 127.0.0.1, tokens from
  `MARIE_DEMO_READ_TOKEN` / `MARIE_DEMO_WRITE_TOKEN` (refuses to start when
  unset, shorter than 16 characters, or equal). Pending actions are printed;
  `POST /demo/approve/<id>` (loopback only, no `Origin`, header
  `X-Demo-Approve: yes`) calls `executor.approve` as the granting user;
  `GET /demo/audit` shows the audit chain.
- `src/mcp.test.ts`: 22 tests, real HTTP on an ephemeral port, the SDK client
  plus raw `fetch` / `node:http`.

### Design choices

1. **Confirmation result and output schema.** The SDK validates
   `structuredContent` against the advertised `outputSchema` at runtime, so a
   confirmation notice would be turned into an error for any command with an
   output schema. Each tool therefore advertises `anyOf: [command output,
   confirmation notice]`, with `type: 'object'` added at the root when the
   command output is an object (2025-era hosts expect an object root; the
   2026 SDK also adds it itself, observed). Alternatives: omit the output
   schema (loses typed results) or return the notice only as text (agents
   cannot read it reliably). The notice is a successful result, not
   `isError`, so a host does not treat it as a failure to retry.
2. **Validation happens once.** The SDK checks arguments against the JSON
   Schema only (`fromJsonSchema`); the executor parses with zod and is the
   authority. Passing the zod schema to the SDK would parse twice and break
   commands with transforms.
3. **Audience binding.** `expectedResource` is always set: a token whose
   `audience` is not the endpoint's URL gets 401 (tested). The spec requires
   it.
4. **Step-up challenge.** Tools outside the token's scopes are not listed. A
   call to one would end as "unknown tool". The endpoint therefore reads the
   JSON body (once, up to 1 MiB), and if a `tools/call` names a registered
   command whose scope the token lacks, it answers 403 with the
   `insufficient_scope` challenge and the scope. This duplicates a check that
   the executor makes anyway (`forbidden`), which still guards every other
   path; the executor's `forbidden` result is mapped to an `isError` result
   whose text begins "forbidden". That branch is not reachable over HTTP today
   (the list and the step-up check come first) and is not tested.
5. **PRM written by hand.** `oauthMetadataResponse` requires a full
   authorization-server metadata object, takes one server, and mirrors that
   metadata at `/.well-known/oauth-authorization-server`. MARIE needs a
   configurable list now and will serve AS metadata from the embedded server
   later, so the five-field document is built in `http.ts`.
6. **Modern only.** `legacy: 'reject'` follows ADR-0012. A client that only
   speaks 2025 gets 400 `-32022` naming `2026-07-28` as supported.
   **Schemas are made once (2026-12-09).** A tool server is built per request; `fromJsonSchema` per request let
   the SDK's Ajv validator compile and keep about 16 MB per request with 206 tools (measured with the real
   registry), and the server ran out of memory after about 65 requests. `toolSchemasOf` keeps one pair of schema
   objects per command.
7. **Origin allow list is hostnames** (SDK helper, port-agnostic): a
   different port on an allowed host passes.

## 3. Verification

### 3.1 `pnpm check` (run)

```
$ pnpm check
 Test Files  4 passed (4)
      Tests  54 passed (54)
Boundaries ok: the core is country-neutral.
Files ok: 73 files, no documents or images outside packages/bench/fixtures/synthetic/, docs/assets/.
Licences ok: 72 packages, all on the allow list.
```

### 3.2 Demo with the SDK client (run)

```
export NVM_DIR="$HOME/.nvm"; . "$NVM_DIR/nvm.sh"; nvm use 24
pnpm build
cd packages/mcp-server
MARIE_DEMO_READ_TOKEN=<random> MARIE_DEMO_WRITE_TOKEN=<random> pnpm demo
```

A client script (not in the repo) with `versionNegotiation: auto` printed:

```
read tools : demo.notes.list
write tools: demo.notes.add, demo.notes.list, demo.notes.post, demo.notes.remove, demo.notes.reverse, demo.notes.seal
add   -> {"id":1}
post  -> {"status":"confirmation_required","pendingActionId":"2704e79a-...","message":"\"demo.notes.post\" needs approval by a human in MARIE before it runs. ... Nothing has been changed yet."} isError= undefined
list  -> {"notes":[{"id":1,"text":"first","state":"draft"}]}
bad   -> Input validation error: Invalid arguments for tool demo.notes.add: data/text must NOT have fewer than 1 characters
read token add -> rejected: Insufficient scope: required "notes:write"
```

Then `curl -X POST -H 'X-Demo-Approve: yes' .../demo/approve/<id>` returned
`{"status":"executed","output":{"id":1,"state":"posted"},"auditSeq":2}`;
without the header: 403. The audit chain showed the `post` event with
`actorType: agent`, `channel: mcp`, `confirmedByUserId: demo-user`,
`pendingActionId`. Raw `curl`: no token gives 401 with
`www-authenticate: Bearer error="invalid_token", error_description="Missing
Authorization header", resource_metadata="http://127.0.0.1:3917/.well-known/oauth-protected-resource/mcp"`;
GET 405; bad Origin 403.

### 3.3 MCP Inspector CLI (run)

`npx @modelcontextprotocol/inspector@2.16.0 --cli` (npm package licence file:
MIT/Apache-2.0 transition notice; permissive; the package was downloaded
into a scratch directory, not into the repo).

- With only `--header "Authorization: Bearer ..."`: the Inspector sends a
  2025-era request and the server answers 400 `-32022` "Unsupported protocol
  version: 2025-11-25", `supported: ["2026-07-28"]`. The CLI defaults to
  `protocolEra: legacy`. This is the expected behaviour of a modern-only
  endpoint and it is a real interop point: tools that default to the old
  handshake cannot connect.
- With a `--config` file whose server entry has `"protocolEra": "modern"`
  (and the `Authorization` header): `tools/list` returned the read tool only;
  `tools/call demo.notes.seal` with the write token returned the
  confirmation notice in `structuredContent`; the read token's call to
  `demo.notes.add` ended client-side with `tool_not_found`.
- Without a token it reported `auth_required` (it treated the 401 as an OAuth
  prompt); I did not run an OAuth flow.

The Inspector created `~/.mcp-inspector/` (outside the repo). The demo was
stopped (`pkill`), and a follow-up request to port 3917 failed to connect.

### 3.4 What I did not do

- No real OAuth flow (no authorization server exists). Only static fake
  tokens through `authenticate`.
- No interop test with Claude Code, claude.ai, Cursor, or any real host. Whether
  they speak 2026-07-28 is open (AI.md section 8).
- `scopeChallenge` on tools was probed but not used (disabled tools fail
  first; listed tools would be visible to everyone).
- SSE responses, `subscriptions/listen`, elicitation/MRTR, tasks and the
  stdio bridge were not touched.

## 4. What did not work or needs care

- **Type error with `exactOptionalPropertyTypes`:** `toNodeHandler`'s
  parameter type declares `method: string` on the request, which Node's
  `IncomingMessage` (`string | undefined`) does not satisfy. `tsc` error
  TS2379. I cast at one place in `http.ts`. Likely an upstream typing bug.
- **No way to list all registry commands** from `@marie/core`; `scopes_supported`
  uses a `Set` subclass whose `has` returns true. A `registry.list()` in the
  core would remove the trick.
- **The SDK's JSON Schema from zod** for outputs includes
  `additionalProperties: false` and `$schema`; I strip `$schema` inside the
  union. Commands with unrepresentable types (Date, transforms) are listed
  with `any` for those parts (`unrepresentable: 'any'`, not tested).
- **Hosts defaulting to the 2025 handshake** (Inspector CLI, the v2 client
  without `versionNegotiation`) get 400 from this endpoint.
- **`tools/call` for an unknown tool** (never registered anywhere) is a
  protocol error from the SDK, not a tool result.

## 5. Open questions

1. Core: add `CommandRegistry.list()` (or `scopes()`); consider whether
   `execute` should return the preview for `confirmation_required` so the
   MCP result can carry it (AI.md 2.4 step 2 says a computed preview is
   stored; `ExecutionResult` has only the id).
2. Core: `actions.get` / `actions.list` (AI.md 2.6) need a read path for
   pending actions; `PendingActionStore` has `get` only and no list.
3. Do we want a 2025-era compatibility path (`legacy: 'stateless'`) for
   hosts that do not yet speak 2026-07-28? The SDK makes it a one-word
   change, but then `Mcp-*` header checks do not apply to those requests.
4. Which authorization-server library: `oidc-provider` is the strongest
   candidate on paper; needs its own spike (mounting on `node:http`,
   storage adapter, consent screen, CIMD status "experimental", resource
   indicator helper).
5. Origin allow list by hostname only: is port-exact matching needed for the
   web UI's origin?
6. The step-up path is only exercised for a scope the token lacks. The
   spec asks for all required scopes in one challenge; with one command per
   call that is one scope.
7. Bearer verification happens on every request (stateless). A real
   `authenticate` needs caching or a cheap lookup.
