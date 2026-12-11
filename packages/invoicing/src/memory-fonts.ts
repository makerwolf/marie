/** The in-memory twin of the font store (migration 0082), for fast tests and the memory server. It holds the same rules as the database. */
import { InvoicingError } from './errors.js';
import type { FontRecord, FontRepository } from './layouts.js';
import type { ActorRef } from './repository.js';

export function createInMemoryFonts(options: { readonly id: () => string; readonly now: () => Date; readonly actor: ActorRef }): FontRepository {
  const rows = new Map<string, FontRecord>();
  const find = (id: string): FontRecord => {
    const record = rows.get(id);
    if (record === undefined) throw new InvoicingError('font_not_found', `No font ${id}.`);
    return record;
  };
  return {
    list: async (listOptions) =>
      [...rows.values()]
        .filter((record) => listOptions?.includeDeleted === true || record.deletedAt === null)
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1)),
    get: async (id, getOptions) => {
      const record = rows.get(id);
      return record === undefined || (record.deletedAt !== null && getOptions?.includeDeleted !== true) ? undefined : record;
    },
    create: async (input) => {
      if ([...rows.values()].some((other) => other.deletedAt === null && other.name === input.name)) throw new InvoicingError('font_name_taken', `Another font is called "${input.name}".`);
      const stamp = options.now().toISOString();
      const record: FontRecord = { ...input, id: options.id(), licenceConfirmedBy: options.actor, licenceConfirmedAt: stamp, deletedAt: null, createdAt: stamp };
      rows.set(record.id, record);
      return record;
    },
    setDeleted: async (id) => {
      const record = find(id);
      if (record.deletedAt !== null) return record;
      const deleted = { ...record, deletedAt: options.now().toISOString() };
      rows.set(id, deleted);
      return deleted;
    },
  };
}
