# ADR-0058: Agent guides are served by the MCP server

- Status: Accepted (2026-12-16)
- Decided by: the owner, 2026-12-16 ("Ja, bauen", after the question how
  the MARIE skills reach Claude when MARIE runs in Docker on a Mac or on a
  Proxmox VM)
- Date: 2026-12-16
- Builds on [ADR-0011](0011-one-command-layer-for-ui-and-mcp.md) and
  [ADR-0012](0012-mcp-server-transport-and-auth.md)

## Context

Three guides tell an agent how to work with MARIE: `marie-basics` (chart
of accounts, tax codes, lifecycles, roles), `marie-booking` (daily
bookkeeping) and `marie-import` (import mappings). They were Claude Code
skills under `.claude/skills/` of the repository. A skill there reaches
only a Claude Code session opened in the repository; a copy in
`~/.claude/skills` reaches every folder but is not updated with MARIE.

MARIE is installed with Docker on a Mac or on a Proxmox VM. The agent
runs on the person's computer, which is not the server in the second
case, so nothing the installation or update of MARIE does can write to
the agent's computer. A guide that describes commands must match the
commands of the server the agent talks to, not those of a newer or older
copy.

Considered:

1. A command of the deployment that copies the skills to
   `~/.claude/skills`: works only where server and agent share a
   computer, and the copy ages after the next update.
2. A Claude Code plugin from the repository: versioned apart from the
   server (a guide can name a command the installed server lacks), Claude
   Code only.
3. The MCP server delivers the guides: they ship with the server, an
   update brings the matching guides, every MCP client receives them,
   nothing is installed.

## Decision

Option 3.

1. **One source.** The guides live in `packages/mcp-server/guides/` as
   Markdown with the frontmatter of a Claude skill (`name`,
   `description`): `basics.md`, `booking.md`, `import.md`. A further file
   `instructions.md` holds the core rules every agent gets. The files of
   `.claude/skills/marie-*/SKILL.md` become symbolic links to them, so a
   Claude Code session in the repository still loads them as skills. The
   guides are English, as the repository; they tell the agent to speak
   German with the person.
2. **Server instructions.** The MCP server sends `instructions` with every
   answer to discovery: the text of `instructions.md` followed by the list
   of guides (name and description) and how to read one. The text is
   built once at start and is the same string for every request (see the
   memory fault of 2026-12-09 in CLAUDE.md). It stays short, a few
   thousand characters at most: it costs context in every conversation.
3. **Three ways to read a guide**, because clients differ in what they
   offer:
   - a resource `marie://guides/<name>` (`text/markdown`);
   - a prompt `<name>` without arguments, whose message is the guide
     (Claude Code shows it as `/mcp__marie__<name>`);
   - a read-only tool `guide.read {name}`, for clients that neither read
     resources nor offer prompts.
4. **No command, no scope, no audit event.** `guide.read`, the resources
   and the prompts belong to the MCP adapter, not to the command
   registry: they return the static text of the installation, never data
   of an organization. They are offered to every authenticated caller,
   whatever scopes the grant holds. This is the one exception to "every
   MCP tool is a command" of ADR-0011, and it stays limited to static
   text shipped with the server.
5. **Drift check.** A test in `pnpm check` reads every guide: frontmatter
   present, names unique, and every command name the guides write in
   backticks (`area.verb`) exists in the registry. A renamed or removed
   command turns it red.
6. **Deployment.** The Docker image carries `packages/mcp-server/guides`
   next to the compiled code. Updating an installation (Docker on a Mac,
   the Proxmox VM) updates the guides; the person installs nothing.

## Consequences

- A personal copy in `~/.claude/skills` is no longer needed and should be
  removed, so it cannot contradict the server's guides.
- Whether a client pulls a guide by itself depends on the wording of the
  instructions; the core rules sit in the instructions so that they hold
  even when no guide is read.
- The guides are part of the server's interface: a change of a command
  that a guide describes changes the guide in the same branch.

## As built (2026-12-16, second pass)

- Each guide carries a one-line `summary` in its frontmatter. The server instructions, the resource and prompt
  descriptions and the description of `guide.read` use it; the long `description` stays for Claude Code, which
  loads the same file as a skill. The instructions are about 2 250 characters now (3 100 before).
- The server serves a guide without its frontmatter; the guides say "guide" and name the skill only as the
  Claude Code form of it.
- In the Claude desktop app (Code tab) the server's prompts were not offered as slash commands, and the
  instructions did not reach a session that the server joined after it had started; `guide.read` worked. Whether
  a session started with the server connected receives the instructions is not checked yet.
