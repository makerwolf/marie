/** Names of programs that send only a technical one. */
const KNOWN: Readonly<Record<string, string>> = {
  'claude-code': 'Claude Code',
  'claude-ai': 'Claude',
  'codex-mcp-client': 'Codex',
  opencode: 'OpenCode',
  'openai-mcp': 'ChatGPT',
};

/** The name of a program as a person knows it, from the `clientInfo` it sends; undefined when it holds none. */
export function programNameOf(clientInfo: unknown): string | undefined {
  const { name, title } = (typeof clientInfo === 'object' && clientInfo !== null ? clientInfo : {}) as { name?: unknown; title?: unknown };
  if (typeof title === 'string' && title.trim() !== '') return title;
  if (typeof name !== 'string') return undefined;
  // The bridge `mcp-remote` puts itself behind the program it speaks for.
  const own = name.replace(/\s*\(via mcp-remote[^)]*\)$/u, '').trim();
  return KNOWN[own.toLowerCase()] ?? own;
}
