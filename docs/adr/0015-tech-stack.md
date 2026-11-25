# ADR-0015: Tech stack

- Status: Accepted
- Date: 2026-11-24
- Decided by: project owner (accepted 2026-11-25)

## Context

The owner has no stack preference and asked for options. Three variants are
compared in [ARCHITECTURE.md, section 6](../ARCHITECTURE.md#6-tech-stack-options):
TypeScript end to end (A), Kotlin/JVM server (B), Go server (C). PostgreSQL,
a TypeScript web frontend and Docker Compose are common to all.

Decisive facts from research:

- MCP SDKs: TypeScript, Python, C#, Go, Rust and Ruby are Tier 1; Java is
  Tier 2 without built-in authorization; Kotlin is Tier 3.
- Mature EN 16931 validation, ZUGFeRD handling, Peppol and EBICS libraries
  are Java libraries. No usable EBICS client was found for Node, Go or
  Python under a compatible licence.
- The owner develops MARIE himself and has TypeScript and web experience.
- Native apps come after the MVP (ADR-0004); React Native is the planned
  route so that the TypeScript code and types are reused.

## Decision

Variant A: TypeScript on server, web and mobile (React Native), PostgreSQL,
plus a small stateless JVM "formats" service for e-invoice validation,
PDF/A-3 extraction and, if the EBICS spike confirms it, EBICS downloads.

## Consequences

- One schema definition per command serves API, MCP, web forms and mobile.
- Country modules are TypeScript packages: data files plus typed rule
  functions, testable without a server.
- The Compose deployment has a JVM container. It is optional for users who
  need neither e-invoice validation nor EBICS, but in practice most will run
  it.
- Money is handled as integers end to end; a lint rule forbids floating-point
  arithmetic on amounts.
- Before the first feature, three spikes de-risk the choice: (1) PDF/A-3
  hybrid invoice output that passes validation, (2) EBICS download against a
  real Austrian bank through the formats service, (3) MCP 2026-07-28 server
  with OAuth against two real hosts.
- Spike 1 passed on 2026-11-25 ([spike 0001](../spikes/0001-hybrid-invoice.md)):
  invoice writing stays in TypeScript.
- If spike 1 or 2 fails in a way that drags most integration code into the
  JVM service, Variant B is reconsidered.

## Alternatives considered

- **Variant B (Kotlin/JVM):** best libraries in one process; weaker MCP SDK
  position, two languages, heavier runtime.
- **Variant C (Go):** best operations profile; most in-house integration
  code.
- **Python server:** see ARCHITECTURE.md, section 6.3.
