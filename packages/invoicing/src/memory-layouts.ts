/** The in-memory twin of the layout store (migration 0078), for fast tests and the memory server. It holds the same rules as the database. */
import { withCurrentColumns } from '@marie/einvoice';
import { InvoicingError } from './errors.js';
import type { DocumentLayoutRepository, LayoutFiles, LayoutRecord, LayoutVersionRecord } from './layouts.js';
import type { ActorRef } from './repository.js';

interface StoredLayout {
  id: string;
  name: string;
  isStandard: boolean;
  deletedAt: string | null;
  createdAt: string;
  versions: LayoutVersionRecord[];
}

export function createInMemoryLayouts(options: { readonly id: () => string; readonly now: () => Date; readonly actor: ActorRef }): DocumentLayoutRepository {
  const rows = new Map<string, StoredLayout>();
  const recordOf = (stored: StoredLayout): LayoutRecord => ({
    id: stored.id,
    name: stored.name,
    isStandard: stored.isStandard,
    deletedAt: stored.deletedAt,
    createdAt: stored.createdAt,
    current: stored.versions.at(-1) as LayoutVersionRecord,
  });
  const find = (id: string): StoredLayout => {
    const stored = rows.get(id);
    if (stored === undefined) throw new InvoicingError('layout_not_found', `No layout ${id}.`);
    return stored;
  };
  const requireNameFree = (name: string, except?: string): void => {
    if ([...rows.values()].some((other) => other.id !== except && other.deletedAt === null && other.name === name)) {
      throw new InvoicingError('layout_name_taken', `Another layout is called "${name}".`);
    }
  };
  const version = (versionNo: number, input: { layout: LayoutVersionRecord['layout'] } & LayoutFiles): LayoutVersionRecord => ({
    versionNo,
    layout: withCurrentColumns(structuredClone(input.layout)),
    logoFileId: input.logoFileId,
    letterPaperFileId: input.letterPaperFileId ?? null,
    letterPaperFollowingFileId: input.letterPaperFollowingFileId ?? null,
    extraImageFileIds: { ...(input.extraImageFileIds ?? {}) },
    createdAt: options.now().toISOString(),
    createdBy: options.actor,
  });

  return {
    list: async (listOptions) =>
      [...rows.values()]
        .filter((stored) => listOptions?.includeDeleted === true || stored.deletedAt === null)
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1))
        .map(recordOf),
    get: async (id, getOptions) => {
      const stored = rows.get(id);
      return stored === undefined || (stored.deletedAt !== null && getOptions?.includeDeleted !== true) ? undefined : recordOf(stored);
    },
    versions: async (id) => [...find(id).versions].reverse(),
    standard: async () => {
      const stored = [...rows.values()].find((candidate) => candidate.isStandard);
      return stored === undefined ? undefined : recordOf(stored);
    },
    create: async (input) => {
      requireNameFree(input.name);
      const stored: StoredLayout = { id: options.id(), name: input.name, isStandard: false, deletedAt: null, createdAt: options.now().toISOString(), versions: [version(1, input)] };
      rows.set(stored.id, stored);
      return recordOf(stored);
    },
    addVersion: async (id, input, expectedVersion) => {
      const stored = find(id);
      const current = stored.versions.length;
      if (current !== expectedVersion) {
        throw new InvoicingError('layout_version_conflict', `The layout is at version ${current}, not ${expectedVersion}. Read it again (layout.get) and repeat the change.`);
      }
      stored.versions.push(version(current + 1, input));
      return recordOf(stored);
    },
    rename: async (id, name) => {
      const stored = find(id);
      requireNameFree(name, id);
      stored.name = name;
      return recordOf(stored);
    },
    setStandard: async (id) => {
      if (id !== null && find(id).deletedAt !== null) throw new InvoicingError('layout_not_found', `No layout ${id}.`);
      for (const stored of rows.values()) stored.isStandard = stored.id === id;
    },
    setDeleted: async (id, deleted) => {
      const stored = find(id);
      if (deleted) {
        if (stored.isStandard) throw new InvoicingError('layout_is_standard', 'The standard layout cannot be deleted: choose another standard first.');
        stored.deletedAt = stored.deletedAt ?? options.now().toISOString();
      } else if (stored.deletedAt !== null) {
        requireNameFree(stored.name, id);
        stored.deletedAt = null;
      }
      return recordOf(stored);
    },
    isLogo: async (fileId) => [...rows.values()].some((stored) => stored.versions.some((entry) => entry.logoFileId === fileId || entry.letterPaperFileId === fileId || entry.letterPaperFollowingFileId === fileId || Object.values(entry.extraImageFileIds).includes(fileId))),
  };
}
