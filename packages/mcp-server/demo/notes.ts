/**
 * DEMO ONLY. Toy commands over made-up data, to try the MCP server by hand.
 * Nothing here is bookkeeping.
 */
import { CommandExecutor, CommandRegistry, InMemoryAuditLog, InMemoryPendingActionStore, DomainError, defineCommand } from '@marie/core';
import { z } from 'zod';

export const DEMO_ORG = 'demo-org';
export const DEMO_USER = 'demo-user';

export interface Note {
  id: number;
  text: string;
  state: 'draft' | 'posted' | 'reversed';
}

const noteId = z.object({ id: z.number().int().min(1) });

export function createDemoNotes(pending = new InMemoryPendingActionStore()) {
  const notes: Note[] = [];
  const registry = new CommandRegistry();
  const audit = new InMemoryAuditLog();

  const find = (id: number): Note => {
    const note = notes.find((candidate) => candidate.id === id);
    if (note === undefined) throw new DomainError('not_found', `No note ${id}`);
    return note;
  };

  registry.register(
    defineCommand({
      name: 'demo.notes.list',
      description: 'List all notes with their state.',
      input: z.object({}),
      output: z.object({ notes: z.array(z.object({ id: z.number(), text: z.string(), state: z.string() })) }),
      scope: 'notes:read',
      risk: 'read',
      handler: () => ({ notes: notes.map((note) => ({ ...note })) }),
    }),
  );
  registry.register(
    defineCommand({
      name: 'demo.notes.add',
      description: 'Add a draft note.',
      input: z.object({ text: z.string().min(1).max(200) }),
      output: noteId,
      scope: 'notes:write',
      risk: 'draft',
      inverse: 'demo.notes.remove',
      handler: ({ text }) => {
        const note: Note = { id: notes.length + 1, text, state: 'draft' };
        notes.push(note);
        return { id: note.id };
      },
    }),
  );
  registry.register(
    defineCommand({
      name: 'demo.notes.remove',
      description: 'Remove a draft note.',
      input: noteId,
      output: noteId,
      scope: 'notes:write',
      risk: 'draft',
      inverse: 'demo.notes.add',
      handler: ({ id }) => {
        const note = find(id);
        if (note.state !== 'draft') throw new DomainError('not_a_draft', 'Only drafts can be removed');
        notes.splice(notes.indexOf(note), 1);
        return { id };
      },
    }),
  );
  registry.register(
    defineCommand({
      name: 'demo.notes.post',
      description: 'Post a draft note. Needs approval by a human.',
      input: noteId,
      output: z.object({ id: z.number(), state: z.literal('posted') }),
      scope: 'notes:post',
      risk: 'book',
      inverse: 'demo.notes.reverse',
      handler: ({ id }) => {
        const note = find(id);
        if (note.state !== 'draft') throw new DomainError('not_a_draft', 'Only drafts can be posted');
        note.state = 'posted';
        return { id, state: 'posted' as const };
      },
      // Read-only: shows the note as it would be posted. It throws when the
      // handler would, so an impossible action is never queued.
      preview: ({ id }) => {
        const note = find(id);
        if (note.state !== 'draft') throw new DomainError('not_a_draft', 'Only drafts can be posted');
        return { wouldPost: { id, text: note.text }, stateBefore: note.state, stateAfter: 'posted' };
      },
    }),
  );
  registry.register(
    defineCommand({
      name: 'demo.notes.reverse',
      description: 'Reverse a posted note. Needs approval by a human.',
      input: noteId,
      output: z.object({ id: z.number(), state: z.literal('reversed') }),
      scope: 'notes:post',
      risk: 'book',
      inverse: 'demo.notes.post',
      handler: ({ id }) => {
        const note = find(id);
        if (note.state !== 'posted') throw new DomainError('not_posted', 'Only posted notes can be reversed');
        note.state = 'reversed';
        return { id, state: 'reversed' as const };
      },
    }),
  );
  registry.register(
    defineCommand({
      name: 'demo.notes.seal',
      description: 'Seal the notebook for good. Always needs approval by a human.',
      input: z.object({}),
      output: z.object({ sealed: z.literal(true) }),
      scope: 'notes:post',
      risk: 'irreversible',
      handler: () => ({ sealed: true as const }),
    }),
  );

  const problems = registry.problems();
  if (problems.length > 0) throw new Error(problems.join('\n'));

  return { registry, audit, pending, notes, executor: new CommandExecutor({ registry, audit, pending }) };
}
