import { describe, expect, it } from 'vitest';
import { COMMIT_HOOKS, CommitHookList, InMemoryAuditLog, InMemoryPendingActionStore, InMemoryUnitOfWork, type CommandContext } from './index.js';

const context: CommandContext = { actor: { type: 'user', id: 'u', scopes: new Set() }, channel: 'api', organizationId: 'o', now: new Date('2026-12-01T10:00:00Z') };
const unit = () => new InMemoryUnitOfWork(new InMemoryAuditLog(), new InMemoryPendingActionStore(), () => 'id');

describe('commit hooks', () => {
  it('run after the work, never inside it, and only on a commit', async () => {
    const seen: string[] = [];
    const result = await unit().run(context, async (scope) => {
      scope.tx.get(COMMIT_HOOKS).add(() => seen.push('commit'), () => seen.push('rollback'));
      seen.push('work');
      return 7;
    });
    expect(result).toBe(7);
    expect(seen).toEqual(['work', 'commit']);
  });

  it('call the rollback function and not the commit function when the work throws', async () => {
    const seen: string[] = [];
    await expect(
      unit().run(context, async (scope) => {
        scope.tx.get(COMMIT_HOOKS).add(() => seen.push('commit'), () => seen.push('rollback'));
        throw new Error('no');
      }),
    ).rejects.toThrow('no');
    expect(seen).toEqual(['rollback']);
  });

  it('drop a hook that throws and still run the others', () => {
    const list = new CommitHookList();
    const seen: string[] = [];
    list.add(() => {
      throw new Error('hook');
    });
    list.add(() => seen.push('second'));
    list.committed();
    list.committed();
    expect(seen).toEqual(['second']);
  });
});
