import type { CommandRegistry, RiskClass } from '@marie/core';

export interface ScopeCommand {
  readonly name: string;
  readonly risk: RiskClass;
  readonly description: string;
}

export interface ScopeInfo {
  readonly scope: string;
  readonly commands: readonly ScopeCommand[];
}

/**
 * The scopes the authorization server offers, taken from the command registry
 * (ADR-0011: the registry is the single source of what exists). The consent
 * screen lists the commands behind each scope so the user sees what they grant.
 */
export function scopeCatalog(registry: CommandRegistry): readonly ScopeInfo[] {
  const byScope = new Map<string, ScopeCommand[]>();
  for (const command of registry.list()) {
    const list = byScope.get(command.scope) ?? [];
    list.push({ name: command.name, risk: command.risk, description: command.description });
    byScope.set(command.scope, list);
  }
  return [...byScope.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([scope, commands]) => ({ scope, commands }));
}
