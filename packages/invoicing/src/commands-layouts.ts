/**
 * Layouts of outgoing documents (ADR-0050, slice 1): the organization's own layouts and the built-in "MARIE Standard".
 *
 * Whoever may change the organization profile may change a layout: scopes `invoices:read` / `invoices:write`. For an agent it is an ordinary write
 * (risk `draft`, no approval): every version can be brought back and no issued document is touched, because an issued document froze its own copy.
 * The logo of a layout is a file stored with `organization_logo.store`, which changes no profile.
 */
import { defineCommand, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import {
  FOOTER_FIELDS,
  LAYOUT_FONTS,
  LAYOUT_FONT_IDS,
  LAYOUT_RANGES,
  DOCUMENT_KINDS,
  LAYOUT_SAMPLE_IDS,
  LOCKED_TABLE_COLUMNS,
  MARIE_STANDARD_LAYOUT,
  MARIE_STANDARD_LAYOUT_KEY,
  OPTIONAL_TABLE_COLUMNS,
  checkLayout,
  extraOverflows,
  frameOverflows,
  infoBlockGrows,
  BLOCK_SIZE_STANDARD_PT,
  INFO_CAPTION_STANDARD_PT,
  SIZED_BLOCKS,
  imageSize,
  layoutAreas,
  layoutErrors,
  layoutSampleInvoice,
  type DocumentLayout,
  type Drawing,
  type LayoutFrameReport,
  type LayoutProblem,
  type RequiredSellerStatement,
  withCurrentColumns,
} from '@marie/einvoice';
import { base64Length, decodeBase64, encodeBase64, sha256Hex } from '@marie/files';
import { organizationOf } from '@marie/ledger';
import { z } from 'zod';
import { ownFontOptions, ownFontRef, ownFontsForCheck, ownFontRefsOf, stylesOf } from './commands-fonts.js';
import { createImageLoader, letterPaperOf, logoOf, profileOf, storedFileOf, taxEnvironment } from './engine.js';
import { ownFontInputs } from './layout-fonts.js';
import { extraImagesOf } from './layout-resolve.js';
import { InvoicingError } from './errors.js';
import type { ImagePurpose } from './logo-image.js';
import { DOCUMENT_LAYOUT_STORE, FONT_STORE, type LayoutFiles, type LayoutRecord, type LayoutVersionRecord } from './layouts.js';
import { MAX_LETTER_PAPER_BYTES, MAX_LOGO_BYTES, checkLogoBytes, requireLogoFile, storeLogoFile } from './commands-master.js';
import { MAX_LAYOUT_FILE_BYTES, buildLayoutFile, embeddedBytes, freeLayoutName, layoutFileName, parseLayoutFile, resolveFonts, type ExportImage } from './layout-file.js';
import { ORGANIZATION_PROFILE_STORE } from './repository.js';
import { printableSellerOf } from './snapshot.js';
import { actorOutput, id } from './schemas.js';
import type { InvoiceCommandOptions } from './commands-documents.js';

/** An id of an organization's layout, or the key of the built-in one. */
const layoutRef = z.union([id, z.literal(MARIE_STANDARD_LAYOUT_KEY)]);
const layoutName = z.string().trim().min(1).max(80);
/** The layout data of the schema version it was written in; `checkLayout` decides whether it is valid. */
const layoutData = z.record(z.string(), z.unknown());
/** Extra image file ids keyed by extra id, capped at the layout's maximum extra count. */
const extraImageFileIdsInput = z
  .record(z.string(), id)
  .refine((map) => Object.keys(map).length <= LAYOUT_RANGES.extrasMax, {
    message: `At most ${LAYOUT_RANGES.extrasMax} extra image files are allowed.`,
  });
/** The draw list of the fast preview (`@marie/einvoice` `Drawing`): coordinates in points from the top-left corner of the page. */
const drawOp = z.discriminatedUnion('t', [
  z.object({ t: z.literal('q') }),
  z.object({ t: z.literal('Q') }),
  z.object({ t: z.literal('m'), m: z.array(z.number()).length(6) }),
  z.object({ t: z.literal('f'), d: z.string(), c: z.string() }),
  z.object({ t: z.literal('s'), d: z.string(), c: z.string(), w: z.number() }),
  z.object({ t: z.literal('x'), x: z.number(), y: z.number(), s: z.number(), c: z.string(), g: z.array(z.number().int()), d: z.array(z.number()), dy: z.array(z.number()).optional() }),
  z.object({ t: z.literal('i'), k: z.string() }),
]);
const drawingOutput = z.object({
  widthPt: z.number(),
  heightPt: z.number(),
  pages: z.array(z.object({ ops: z.array(drawOp) })),
  /** The outline of each glyph the text runs use, by the id they hold: SVG path data, 1000 units to the em, y pointing down. */
  glyphs: z.record(z.string(), z.string()),
  /** The images the pages draw, by the sha256 of their bytes; `contentBase64` is null for one the caller listed in `knownImages`. */
  images: z.record(z.string(), z.object({ mimeType: z.string(), contentBase64: z.string().nullable() })),
});
const layoutFrame = z.object({
  element: z.string(),
  index: z.number().int().optional(),
  /** `logo` or `name` for the logo element; `text` or `image` for an `extra`. */
  kind: z.enum(['logo', 'name', 'text', 'image']).optional(),
  /** The id of an `extra`. */
  id: z.string().optional(),
  page: z.number().int(),
  xMm: z.number(),
  yMm: z.number(),
  widthMm: z.number(),
  heightMm: z.number(),
  /** A free frame whose content did not fit: lines were not drawn. */
  overflow: z.boolean().optional(),
});
const rectOutput = z.object({ xMm: z.number(), yMm: z.number(), widthMm: z.number(), heightMm: z.number() });
const areasOutput = z.object({ letterhead: rectOutput, footer: rectOutput, infoBlock: rectOutput });
const problemOutput = z.object({ severity: z.enum(['error', 'warning']), code: z.string(), path: z.string(), subject: z.string().optional() });

const summaryOutput = z.object({
  builtIn: z.boolean(),
  /** The key of the built-in layout; null on an organization's own layout. */
  key: z.string().nullable(),
  /** The id of an organization's own layout; null on the built-in one. */
  id: id.nullable(),
  name: z.string(),
  /** The number of the newest version; null on the built-in layout, which is code and has no versions. */
  versionNo: z.int().nullable(),
  /** Exactly one layout of the list is the standard. */
  isStandard: z.boolean(),
  /** The built-in layout shows the logo of the organization profile. */
  logoFileId: id.nullable(),
  /** The letter paper (Briefpapier) of the first page, a file stored with organization_logo.store (purpose letter_paper); null: none. While it is set logo, contact block and footer are not printed. */
  letterPaperFileId: id.nullable(),
  /** The own image of the pages after the first (used when the layout's `letterPaper.followingPages` is `own`); null: none. */
  letterPaperFollowingFileId: id.nullable(),
  /** The image files of the layout's image extras (a seal, a signature as a picture), by the extra's id in the layout data; stored with organization_logo.store. `{}`: none. */
  extraImageFileIds: z.record(z.string(), id),
});

const rangeOutput = z.object({ min: z.number(), max: z.number() });

const versionOutput = z.object({ versionNo: z.int(), createdAt: z.string(), createdBy: actorOutput });

const BUILT_IN_NAME = 'MARIE Standard';

type Summary = z.output<typeof summaryOutput>;

const summaryOf = (record: LayoutRecord): Summary => ({
  builtIn: false,
  key: null,
  id: record.id,
  name: record.name,
  versionNo: record.current.versionNo,
  isStandard: record.isStandard,
  logoFileId: record.current.logoFileId,
  letterPaperFileId: record.current.letterPaperFileId,
  letterPaperFollowingFileId: record.current.letterPaperFollowingFileId,
  extraImageFileIds: { ...record.current.extraImageFileIds },
});

const versionView = (version: LayoutVersionRecord): z.output<typeof versionOutput> => ({ versionNo: version.versionNo, createdAt: version.createdAt, createdBy: version.createdBy });

/** The layout data and the logo a reference stands for: the built-in layout is code, an own layout its newest version. */
async function resolveRef(context: HandlerContext, ref: string): Promise<{ readonly summary: Summary; readonly layout: DocumentLayout; readonly record: LayoutRecord | undefined }> {
  const standard = await context.tx.get(DOCUMENT_LAYOUT_STORE).standard();
  if (ref === MARIE_STANDARD_LAYOUT_KEY) {
    const profile = await profileOf(context);
    return {
      summary: { builtIn: true, key: MARIE_STANDARD_LAYOUT_KEY, id: null, name: BUILT_IN_NAME, versionNo: null, isStandard: standard === undefined, logoFileId: profile?.logoFileId ?? null, letterPaperFileId: null, letterPaperFollowingFileId: null, extraImageFileIds: {} },
      layout: MARIE_STANDARD_LAYOUT,
      record: undefined,
    };
  }
  const record = await context.tx.get(DOCUMENT_LAYOUT_STORE).get(ref);
  if (record === undefined) throw new InvoicingError('layout_not_found', `No layout ${ref}.`);
  return { summary: summaryOf(record), layout: record.current.layout, record };
}

async function requireOwn(context: HandlerContext, ref: string): Promise<LayoutRecord> {
  if (ref === MARIE_STANDARD_LAYOUT_KEY) throw new InvoicingError('layout_built_in', 'The built-in layout "MARIE Standard" cannot be changed, renamed or deleted: make a copy with layout.create.');
  const record = await context.tx.get(DOCUMENT_LAYOUT_STORE).get(ref);
  if (record === undefined) throw new InvoicingError('layout_not_found', `No layout ${ref}.`);
  return record;
}

/** A name that the built-in layout has is not given again: two layouts of that name in one list could not be told apart. */
function requireNameFree(name: string): void {
  if (name.toLowerCase() === BUILT_IN_NAME.toLowerCase()) throw new InvoicingError('layout_name_taken', `"${BUILT_IN_NAME}" is the name of the built-in layout.`);
}

export function registerLayoutCommands(registry: CommandRegistry, countries: CountryRegistry, options: InvoiceCommandOptions): void {
  /** An image of a layout is a file that `organization_logo.store` marked (the same check as the profile's logo); a letter paper has its own size limit. */
  const requireImage = (context: HandlerContext, fileId: string | null | undefined, field = 'logoFileId', purpose: ImagePurpose = 'logo'): Promise<void> => requireLogoFile(context, fileId ?? null, field, purpose);
  const requireFiles = async (context: HandlerContext, files: LayoutFiles): Promise<void> => {
    const checked = new Set<string>();
    const once = async (fileId: string | null | undefined, field: string, purpose: ImagePurpose = 'logo'): Promise<void> => {
      if (fileId === null || fileId === undefined) return;
      const key = `${fileId}:${purpose}`;
      if (checked.has(key)) return;
      await requireImage(context, fileId, field, purpose);
      checked.add(key);
    };
    await once(files.logoFileId, 'logoFileId');
    await once(files.letterPaperFileId, 'letterPaperFileId', 'letter_paper');
    await once(files.letterPaperFollowingFileId, 'letterPaperFollowingFileId', 'letter_paper');
    for (const [extraId, fileId] of Object.entries(files.extraImageFileIds ?? {})) await once(fileId, `extraImageFileIds.${extraId}`);
  };
  /** The map of the image extras without the entries of an id that is no image extra of the layout (an extra that was removed leaves no file behind on the version). */
  const alignedImages = (layout: unknown, map: Readonly<Record<string, string>>): Record<string, string> => {
    const extras = (layout as { extras?: unknown } | undefined)?.extras;
    const imageIds = new Set(Array.isArray(extras) ? extras.filter((extra): extra is { id: string } => typeof extra === 'object' && extra !== null && (extra as { kind?: unknown }).kind === 'image' && typeof (extra as { id?: unknown }).id === 'string').map((extra) => extra.id) : []);
    return Object.fromEntries(Object.entries(map).filter(([extraId]) => imageIds.has(extraId)));
  };

  /** Height over width of a stored image, undefined when there is none or its size cannot be read. */
  async function ratioOf(context: HandlerContext, fileId: string | null | undefined): Promise<number | undefined> {
    const image = await storedFileOf(context, fileId);
    const size = image === undefined ? undefined : imageSize(image.bytes);
    return size === undefined ? undefined : size.height / size.width;
  }

  /** The statements of the business the country asks for on the first page, for this organization's profile. */
  async function requiredStatementsOf(context: HandlerContext): Promise<readonly RequiredSellerStatement[]> {
    const organization = await organizationOf(context);
    const profile = await profileOf(context);
    return countries.get(organization.country).invoiceRules.requiredSellerStatements({
      vatId: profile?.vatId ?? null,
      taxNumber: profile?.taxNumber ?? null,
      companyRegisterNumber: profile?.companyRegisterNumber ?? null,
    });
  }

  /** The check of a layout against what is known of its files: whether there is a logo, the ids of the image extras and the letter paper (with the ratios of its images). */
  async function checkWith(context: HandlerContext, layout: unknown, known: { readonly hasLogo: boolean; readonly extraImageIds: readonly string[]; readonly paper?: { readonly hasFollowing: boolean; readonly ratio?: number | undefined; readonly followingRatio?: number | undefined } | undefined; readonly stored?: boolean }): Promise<LayoutProblem[]> {
    return checkLayout(layout, { requiredSellerStatements: await requiredStatementsOf(context), hasLogo: known.hasLogo, extraImageIds: known.extraImageIds, ownFonts: await ownFontsForCheck(context), ...(known.paper !== undefined && { letterPaper: known.paper }), allowUnknownKeys: known.stored === true });
  }

  async function problemsOf(context: HandlerContext, layout: unknown, files: LayoutFiles, stored = false): Promise<LayoutProblem[]> {
    const paper =
      files.letterPaperFileId === null || files.letterPaperFileId === undefined
        ? undefined
        : {
            hasFollowing: files.letterPaperFollowingFileId !== null && files.letterPaperFollowingFileId !== undefined,
            ratio: await ratioOf(context, files.letterPaperFileId),
            followingRatio: await ratioOf(context, files.letterPaperFollowingFileId),
          };
    return checkWith(context, layout, { hasLogo: files.logoFileId !== null, extraImageIds: Object.keys(files.extraImageFileIds ?? {}), paper, stored });
  }

  /** Refuses a layout that is no valid layout or drops a statement the country asks for on the first page. The problems are in the message, as JSON. */
  async function requireValid(context: HandlerContext, layout: unknown, files: LayoutFiles, stored = false): Promise<DocumentLayout> {
    // Warnings do not refuse a layout; they are shown by layout.preview.
    const problems = layoutErrors(await problemsOf(context, layout, files, stored));
    if (problems.length > 0) {
      throw new InvoicingError('layout_invalid', `The layout is refused (${problems.length} problem${problems.length === 1 ? '' : 's'}): ${JSON.stringify(problems)}`);
    }
    return layout as DocumentLayout;
  }

  registry.register(
    defineCommand({
      name: 'layout.list',
      description:
        'The layouts of outgoing documents (invoices, estimates, cancellation documents): the built-in "MARIE Standard" first (`builtIn: true`, key `marie_standard`), then the organization\'s own. ' +
        'Exactly one is the standard: new documents are issued with it. Deleted layouts are left out.',
      input: z.object({}),
      output: z.object({ layouts: z.array(summaryOutput) }),
      scope: 'invoices:read',
      risk: 'read',
      handler: async (_input, context) => {
        const own = await context.tx.get(DOCUMENT_LAYOUT_STORE).list();
        const built = (await resolveRef(context, MARIE_STANDARD_LAYOUT_KEY)).summary;
        return { layouts: [built, ...own.map(summaryOf)] };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'layout.get',
      description: 'One layout with its data (`layout`, a schema version 1 object), its logo and the list of its versions, newest first. `id` is the id of an own layout or `marie_standard`.',
      input: z.object({ id: layoutRef }),
      output: summaryOutput.extend({ layout: layoutData, versions: z.array(versionOutput) }),
      scope: 'invoices:read',
      risk: 'read',
      handler: async (input, context) => {
        const { summary, layout, record } = await resolveRef(context, input.id);
        const versions = record === undefined ? [] : (await context.tx.get(DOCUMENT_LAYOUT_STORE).versions(record.id)).map(versionView);
        return { ...summary, layout: layout as unknown as Record<string, unknown>, versions };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'layout.create',
      description:
        'Make a new layout as a copy of another one: `copyFrom` is an id or `marie_standard` (the default). It becomes version 1 and is not the standard until layout.set_standard. ' +
        'A copy of the built-in layout takes the logo of the organization profile; a copy of an own layout takes that layout\'s logo, letter paper and extra images.',
      input: z.object({ name: layoutName, copyFrom: layoutRef.default(MARIE_STANDARD_LAYOUT_KEY) }),
      output: summaryOutput,
      scope: 'invoices:write',
      risk: 'draft',
      inverse: 'layout.delete',
      handler: async (input, context) => {
        requireNameFree(input.name);
        const source = await resolveRef(context, input.copyFrom);
        const files = { logoFileId: source.summary.logoFileId, letterPaperFileId: source.summary.letterPaperFileId, letterPaperFollowingFileId: source.summary.letterPaperFollowingFileId, extraImageFileIds: source.summary.extraImageFileIds };
        const layout = await requireValid(context, source.layout, files, true);
        return summaryOf(await context.tx.get(DOCUMENT_LAYOUT_STORE).create({ name: input.name, layout, ...files }));
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'layout.update',
      description:
        'Save a new version of a layout: give the whole layout (as layout.get shows it), the version you read (`expectedVersion`, required) and, to change the logo, `logoFileId` ' +
        '(a file stored with organization_logo.store; null takes the logo away; left out keeps it). `letterPaperFileId` and `letterPaperFollowingFileId` do the same for the letter paper (Briefpapier: a full-page PNG or JPEG ' +
        'stored with organization_logo.store, purpose letter_paper; the pages after the first use it, an image of their own or none as the layout\'s `letterPaper.followingPages` says). While a letter paper is set the logo, the contact block and the footer are not printed ' +
        'and `letterPaper.statesSeller` is the person\'s statement that the paper carries the seller\'s statements. The layout is checked: a problem refuses it with `layout_invalid` and lists the problems ' +
        '(code, path) in the message, for example a statement of the business the country asks for on the first page that the footer leaves out. A newer version refuses with `layout_version_conflict`. ' +
        '`layout.type.sizes.<block>` gives a block a type size of its own in points (layout.options `blockSizes`); `layout.infoBlock` sets the block with the number and the dates: `arrangement` (`above`: caption small above the value; `beside`: caption small on the left; `spread`: caption left and value right-aligned, both in the size of the values), `captionSizePt` (the size of the small caption in points, for `above` and `beside`; layout.options `ranges.infoCaptionSizePt`), a free frame `free` and `verticalAlign` (`top`, the standard, or `bottom`: the facts end at the lower edge of the free frame and grow upwards; without a frame they end at the lower edge of the address field when the room is enough). ' +
        '`layout.footer.columnAlign` sets the text alignment per footer column (`left`, `center`, `right`; null or no entry: left in its place, the anchor side in a free frame). ' +
        '`layout.guides` (at most 50, layout.options `ranges.guidesMax`) are lines of the editor, `{ axis: "vertical" | "horizontal", atMm }` (a vertical one from the left page edge, a horizontal one from the top, in steps of 0.1 mm inside the page): they help to place elements and are never printed. ' +
        'Further elements: `layout.extras` (at most 12) are free text fields and images in the letterhead, the footer or at the end of the body (see layout.options for the ranges); the image file of an image extra is `extraImageFileIds[<extra id>]` ' +
        '(the whole map replaces the one of the version; left out keeps it; entries of an id that is no image extra of the layout are dropped; an image extra without a file is refused with `extra_image_missing`). ' +
        'The built-in layout cannot be changed (`layout_built_in`). Documents already issued keep the layout they were issued with.',
      input: z.object({ id: layoutRef, layout: layoutData, logoFileId: id.nullable().optional(), letterPaperFileId: id.nullable().optional(), letterPaperFollowingFileId: id.nullable().optional(), extraImageFileIds: extraImageFileIdsInput.optional(), expectedVersion: z.int().min(1) }),
      output: summaryOutput,
      scope: 'invoices:write',
      risk: 'draft',
      inverse: 'layout.restore_version',
      handler: async (input, context) => {
        const record = await requireOwn(context, input.id);
        const files = {
          logoFileId: input.logoFileId === undefined ? record.current.logoFileId : input.logoFileId,
          letterPaperFileId: input.letterPaperFileId === undefined ? record.current.letterPaperFileId : input.letterPaperFileId,
          letterPaperFollowingFileId: input.letterPaperFollowingFileId === undefined ? record.current.letterPaperFollowingFileId : input.letterPaperFollowingFileId,
          extraImageFileIds: alignedImages(input.layout, input.extraImageFileIds === undefined ? record.current.extraImageFileIds : input.extraImageFileIds),
        };
        await requireFiles(context, files);
        const layout = await requireValid(context, input.layout, files);
        return summaryOf(await context.tx.get(DOCUMENT_LAYOUT_STORE).addVersion(record.id, { layout, ...files }, input.expectedVersion));
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'layout.rename',
      description: 'Rename a layout (1 to 80 characters, not used by another layout, not the name of the built-in one).',
      input: z.object({ id: layoutRef, name: layoutName }),
      output: summaryOutput,
      scope: 'invoices:write',
      risk: 'draft',
      inverse: 'layout.rename',
      handler: async (input, context) => {
        const record = await requireOwn(context, input.id);
        requireNameFree(input.name);
        return summaryOf(await context.tx.get(DOCUMENT_LAYOUT_STORE).rename(record.id, input.name));
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'layout.set_standard',
      description: 'Make a layout the standard: documents issued from now on use it, and so do the previews of drafts. `id` is an id or `marie_standard`. Issued documents keep their layout.',
      input: z.object({ id: layoutRef }),
      output: z.object({ layouts: z.array(summaryOutput) }),
      scope: 'invoices:write',
      risk: 'draft',
      inverse: 'layout.set_standard',
      handler: async (input, context) => {
        const store = context.tx.get(DOCUMENT_LAYOUT_STORE);
        await store.setStandard(input.id === MARIE_STANDARD_LAYOUT_KEY ? null : (await requireOwn(context, input.id)).id);
        return { layouts: [(await resolveRef(context, MARIE_STANDARD_LAYOUT_KEY)).summary, ...(await store.list()).map(summaryOf)] };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'layout.restore_version',
      description:
        'Bring an older version of a layout back as a new version (`versionNo` is the one to copy, `expectedVersion` the newest you read). The layout is checked again against what the country asks for now.',
      input: z.object({ id: layoutRef, versionNo: z.int().min(1), expectedVersion: z.int().min(1) }),
      output: summaryOutput,
      scope: 'invoices:write',
      risk: 'draft',
      inverse: 'layout.restore_version',
      handler: async (input, context) => {
        const record = await requireOwn(context, input.id);
        const store = context.tx.get(DOCUMENT_LAYOUT_STORE);
        const old = (await store.versions(record.id)).find((version) => version.versionNo === input.versionNo);
        if (old === undefined) throw new InvoicingError('layout_not_found', `Layout ${record.id} has no version ${input.versionNo}.`);
        const files = { logoFileId: old.logoFileId, letterPaperFileId: old.letterPaperFileId, letterPaperFollowingFileId: old.letterPaperFollowingFileId, extraImageFileIds: old.extraImageFileIds };
        const layout = await requireValid(context, old.layout, files, true);
        return summaryOf(await store.addVersion(record.id, { layout, ...files }, input.expectedVersion));
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'layout.delete',
      description:
        'Delete a layout (it is kept and can be brought back with `deleted: false`; its name must then be free). The standard layout and the built-in one cannot be deleted (`layout_is_standard`, `layout_built_in`): ' +
        'choose another standard first. Issued documents keep their layout.',
      input: z.object({ id: layoutRef, deleted: z.boolean().default(true) }),
      output: summaryOutput.extend({ deleted: z.boolean() }),
      scope: 'invoices:write',
      risk: 'draft',
      inverse: 'layout.delete',
      handler: async (input, context) => {
        if (input.id === MARIE_STANDARD_LAYOUT_KEY) throw new InvoicingError('layout_built_in', 'The built-in layout "MARIE Standard" cannot be changed, renamed or deleted: make a copy with layout.create.');
        const store = context.tx.get(DOCUMENT_LAYOUT_STORE);
        const record = await store.get(input.id, { includeDeleted: true });
        if (record === undefined) throw new InvoicingError('layout_not_found', `No layout ${input.id}.`);
        if (!input.deleted && record.deletedAt !== null) {
          // A layout comes back only with fonts that still exist: a font that was deleted since cannot be drawn with.
          const known = await ownFontsForCheck(context);
          const gone = ownFontRefsOf(record.current.layout).filter((ref) => known[ref] === undefined);
          if (gone.length > 0) {
            throw new InvoicingError('layout_invalid', `The layout is refused (${gone.length} problem${gone.length === 1 ? '' : 's'}): ${JSON.stringify(gone.map((ref) => ({ severity: 'error', code: 'unknown_value', path: (record.current.layout as DocumentLayout).type.headingFont === ref ? 'type.headingFont' : 'type.baseFont', subject: ref })))}`);
          }
        }
        const changed = await store.setDeleted(record.id, input.deleted);
        return { ...summaryOf(changed), deleted: changed.deletedAt !== null };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'layout.options',
      description:
        'What a layout editor offers: the fonts (id, label, kind, scripts, tabular figures, styles; the own fonts of the organization come after the shipped ones as `own:<uuid>`, see font.list), the ranges the check enforces (margin, base size, logo size, footer columns, items and text length, minimum contrast of the accent colour, the free positions and the smallest frame, the further elements: count, text length, size at the end of the body), the areas free elements may use per form of the address field, ' +
        'the locked and the optional table columns, the footer fields, the sample documents of layout.preview, the kinds of document (`documentKinds`: a layout may change the table columns per kind in `deviations`) and the statements of the business the organization\'s country asks for on the first page (`requiredSellerStatements`).',
      input: z.object({}),
      output: z.object({
        /** The fonts MARIE ships, then the organization's own fonts (`kind: own`, id `own:<uuid>`, with the `styles` that have a file; a missing style is drawn with the regular file). */
        fonts: z.array(z.object({ id: z.string(), label: z.string(), kind: z.enum(['sans', 'serif', 'condensed', 'mono', 'own']), scripts: z.array(z.string()), tabularFigures: z.boolean(), styles: z.array(z.string()) })),
        ranges: z.object({
          marginMm: rangeOutput,
          baseSizePt: rangeOutput,
          logoWidthMm: rangeOutput,
          /** The size in points of a free text (`extras[].sizePt`). */
          extraTextSizePt: rangeOutput,
          logoHeightMm: rangeOutput,
          /** Form A (window from 27 mm): a logo higher than this reaches into the window. */
          logoHeightFormAMaxMm: z.number(),
          footerColumns: rangeOutput,
          footerItemsPerColumnMax: z.int(),
          footerTextLength: rangeOutput,
          minAccentContrast: z.number(),
          /** Free positions: distance of the anchor-side edge, distance of the top, width and largest height of a frame (millimetres). */
          freeXMm: rangeOutput,
          freeYMm: rangeOutput,
          frameWidthMm: rangeOutput,
          frameMaxHeightMm: rangeOutput,
          /** Further elements (free text fields and images): the most, the characters of a text, the width and largest height of an element at the end of the body, the space above it (millimetres). */
          extrasMax: z.int(),
          extraTextLength: rangeOutput,
          extraBodyWidthMm: rangeOutput,
          extraBodyMaxHeightMm: rangeOutput,
          extraSpaceAboveMm: rangeOutput,
          /** The size in points of the small caption of the block with the number and the dates (`infoBlock.captionSizePt`), and the size it has when none is set (at the base size 9, in proportion to the block's size). */
          infoCaptionSizePt: rangeOutput,
          infoCaptionStandardPt: z.number(),
          /** Guides (`guides`, never printed): the most, and the range of a vertical (from the left edge) and a horizontal one (from the top), in steps of 0.1 millimetre. */
          guidesMax: z.int(),
          guideXMm: rangeOutput,
          guideYMm: rangeOutput,
        }),
        /** The blocks that can have a type size of their own (`type.sizes.<block>`, points as printed): the size each has at the base size 9, and its range. */
        blockSizes: z.array(z.object({ block: z.string(), standardPt: z.number(), min: z.number(), max: z.number() })),
        /** The room of free elements per address field form, in millimetres from the top-left corner of the page. */
        areas: z.object({ A: areasOutput, B: areasOutput }),
        lockedTableColumns: z.array(z.string()),
        optionalTableColumns: z.array(z.string()),
        footerFields: z.array(z.string()),
        samples: z.array(z.string()),
        /** The kinds of document a layout may deviate for (`deviations.<kind>.table.columns`) and that `layout.preview` can draw a sample as (`documentKind`). */
        documentKinds: z.array(z.string()),
        requiredSellerStatements: z.array(z.string()),
      }),
      scope: 'invoices:read',
      risk: 'read',
      handler: async (_input, context) => ({
        fonts: [
          ...LAYOUT_FONT_IDS.map((fontId) => {
            const font = LAYOUT_FONTS[fontId];
            return { id: font.id, label: font.label, kind: font.kind, scripts: [...font.scripts], tabularFigures: font.tabularFigures, styles: ['regular', 'bold', 'italic', 'boldItalic'] };
          }),
          ...(await ownFontOptions(context)),
        ],
        ranges: {
          marginMm: { ...LAYOUT_RANGES.marginMm },
          baseSizePt: { ...LAYOUT_RANGES.baseSizePt },
          logoWidthMm: { ...LAYOUT_RANGES.logoWidthMm },
          extraTextSizePt: { ...LAYOUT_RANGES.extraTextSizePt },
          logoHeightMm: { ...LAYOUT_RANGES.logoHeightMm },
          logoHeightFormAMaxMm: LAYOUT_RANGES.logoHeightFormAMaxMm,
          footerColumns: { ...LAYOUT_RANGES.footerColumns },
          footerItemsPerColumnMax: LAYOUT_RANGES.footerItemsPerColumn.max,
          footerTextLength: { ...LAYOUT_RANGES.footerTextLength },
          minAccentContrast: LAYOUT_RANGES.minAccentContrast,
          freeXMm: { ...LAYOUT_RANGES.freeXMm },
          freeYMm: { ...LAYOUT_RANGES.freeYMm },
          frameWidthMm: { ...LAYOUT_RANGES.frameWidthMm },
          frameMaxHeightMm: { ...LAYOUT_RANGES.frameMaxHeightMm },
          extrasMax: LAYOUT_RANGES.extrasMax,
          extraTextLength: { ...LAYOUT_RANGES.extraTextLength },
          extraBodyWidthMm: { ...LAYOUT_RANGES.extraBodyWidthMm },
          extraBodyMaxHeightMm: { ...LAYOUT_RANGES.extraBodyMaxHeightMm },
          extraSpaceAboveMm: { ...LAYOUT_RANGES.extraSpaceAboveMm },
          infoCaptionSizePt: { ...LAYOUT_RANGES.infoCaptionSizePt },
          infoCaptionStandardPt: INFO_CAPTION_STANDARD_PT,
          guidesMax: LAYOUT_RANGES.guidesMax,
          guideXMm: { ...LAYOUT_RANGES.guideXMm },
          guideYMm: { ...LAYOUT_RANGES.guideYMm },
        },
        blockSizes: SIZED_BLOCKS.map((block) => ({ block, standardPt: BLOCK_SIZE_STANDARD_PT[block], ...LAYOUT_RANGES.blockSizePt[block] })),
        areas: { A: layoutAreas('A'), B: layoutAreas('B') },
        lockedTableColumns: [...LOCKED_TABLE_COLUMNS],
        optionalTableColumns: [...OPTIONAL_TABLE_COLUMNS],
        footerFields: [...FOOTER_FIELDS],
        samples: [...LAYOUT_SAMPLE_IDS],
        documentKinds: [...DOCUMENT_KINDS],
        requiredSellerStatements: [...(await requiredStatementsOf(context))],
      }),
    }),
  );

  registry.register(
    defineCommand({
      name: 'layout.preview',
      description:
        'Draw a sample document with a layout that is not saved: give the layout data (as layout.get shows it), optionally a logo (`logoFileId`: a file stored with organization_logo.store; null: no logo; left out: the profile\'s logo) ' +
        'and a `sample` (short, several_pages, discount_advance, payment_code, long_recipient, estimate; default short) in `language` de or en (default de). ' +
        '`documentKind` (invoice, estimate, cancellation, advance, final) draws the sample as that kind of document with its title, so that the layout\'s deviation for it shows. ' +
        'The layout is checked as layout.update checks it. `problems` lists all of them with their `severity`: with an error there is no page (`contentBase64` is null, `frames` is empty, the page size is null and `pageCount` is 0); ' +
        'warnings (`elements_overlap`, `content_overflows`: lines of a free frame or of a text extra that did not fit; `content_grows`: the information block needed more room than its frame and became higher, nothing is left out) come with the page. Without errors `contentBase64` is the PDF, ' +
        'drawn with the organization\'s own data and invented recipient and lines, marked as a draft. `frames` says where the renderer drew each element (logo, contact, returnAddress, addressField, infoBlock, table, paymentCode, footer, footerColumn), ' +
        'in millimetres from the top-left corner of the page, with its page number from 1 (`table`, `footer` and `footerColumn` once per page); `logo` has `kind` logo or name. A free `contact` or `footerColumn` reports its frame, with `overflow: true` when lines were cut. A further element is the frame `extra` with its `id` and `kind` (`text` or `image`); one at the end of the body reports what it took. ' +
        '`areas` is the room of free elements (letterhead, footer) for the layout\'s address field form, null when that is not valid. Nothing is stored. ' +
        'Agents ask for the default `output: \'pdf\'`. `output: \'drawing\'` is for the layout editor of the web app: the same page as a draw list in `drawing` (the calls of the renderer, with the outlines of the glyphs and the images by their sha256; `contentBase64` is null; `knownImages` lists images the caller has already, whose bytes are then left out); problems, `frames`, the page size and `pageCount` are the same in both.',
      input: z.object({
        layout: layoutData,
        logoFileId: id.nullable().optional(),
        /** The letter paper to draw the layout with (not saved); left out or null: none. */
        letterPaperFileId: id.nullable().optional(),
        letterPaperFollowingFileId: id.nullable().optional(),
        /** The image files of the layout's image extras, by the extra's id (not saved); left out: none, and an image extra is then `extra_image_missing`. */
        extraImageFileIds: extraImageFileIdsInput.optional(),
        sample: z.enum(LAYOUT_SAMPLE_IDS).default('short'),
        language: z.enum(['de', 'en']).default('de'),
        /** Draw the sample as this kind of document (title, labels and block of the kind), so that a deviation for it shows. Default: the `estimate` sample is an estimate, every other sample an invoice. */
        documentKind: z.enum(DOCUMENT_KINDS).optional(),
        /** `pdf` (default): the real PDF in `contentBase64`. `drawing`: the draw list of the same page in `drawing` (the fast preview of the web app). */
        output: z.enum(['pdf', 'drawing']).default('pdf'),
        /** `output: drawing`: the sha256 of images the caller holds already; their bytes are left out. */
        knownImages: z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(32).optional(),
      }),
      output: z.object({
        problems: z.array(problemOutput),
        areas: areasOutput.nullable(),
        contentBase64: z.string().nullable(),
        /** The draw list for `output: drawing`; null otherwise and where there is no page. */
        drawing: drawingOutput.nullable(),
        frames: z.array(layoutFrame),
        pageWidthMm: z.number().nullable(),
        pageHeightMm: z.number().nullable(),
        pageCount: z.number().int(),
        /** True when the page was drawn with a letter paper: the frames of logo, contact and footer are then absent. */
        letterPaper: z.boolean(),
      }),
      scope: 'invoices:read',
      risk: 'read',
      handler: async (input, context) => {
        const profile = await profileOf(context);
        if (profile === undefined) throw new InvoicingError('profile_missing', 'Enter the organization profile first (organization_profile.set).');
        const logoFileId = input.logoFileId === undefined ? (profile.logoFileId ?? null) : input.logoFileId;
        const files = {
          logoFileId,
          letterPaperFileId: input.letterPaperFileId ?? null,
          letterPaperFollowingFileId: input.letterPaperFollowingFileId ?? null,
          extraImageFileIds: alignedImages(input.layout, input.extraImageFileIds ?? {}),
        };
        await requireFiles(context, files);
        const problems = await problemsOf(context, input.layout, files);
        const form = (input.layout['addressField'] as { form?: unknown } | undefined)?.form;
        const areas = form === 'A' || form === 'B' ? layoutAreas(form) : null;
        if (layoutErrors(problems).length > 0) return { problems: problems.map((problem) => ({ ...problem })), areas, contentBase64: null, drawing: null, frames: [], pageWidthMm: null, pageHeightMm: null, pageCount: 0, letterPaper: false };
        const organization = await organizationOf(context);
        const module = countries.get(organization.country);
        const language = input.language === 'en' ? ('en' as const) : ('de-AT' as const);
        const today = context.now.toISOString().slice(0, 10);
        // The standard rate of the country: the highest rate of a taxable output code; 20 % where no tax profile is set yet.
        let rateBp = 2000;
        try {
          const rates = (await taxEnvironment(context, countries, today)).codes.filter((code) => code.direction !== 'input' && code.category === 'taxable').map((code) => code.rate);
          if (rates.length > 0) rateBp = Math.max(...rates);
        } catch {
          // keep the fallback
        }
        const printable = layoutSampleInvoice({
          sample: input.sample,
          language,
          seller: printableSellerOf(profile, language),
          footerText: profile.invoiceFooterText ?? undefined,
          labels: module.invoiceTexts.labels(language),
          rateBp,
          today,
          ...(input.documentKind !== undefined && { documentKind: input.documentKind }),
        });
        try {
          const report: LayoutFrameReport = { frames: [], pageWidthMm: 0, pageHeightMm: 0, pageCount: 0 };
          const loader = createImageLoader(context);
          const logo = await loader.load(logoFileId, 'logo');
          const extraImages = await extraImagesOf(context, files.extraImageFileIds, loader);
          const letterPaper = await loader.load(files.letterPaperFileId, 'letter_paper');
          const letterPaperFollowing = letterPaper === undefined ? undefined : await loader.load(files.letterPaperFollowingFileId, 'letter_paper');
          const renderInput = {
            printable,
            en16931: undefined,
            createdAt: context.now,
            layout: input.layout as unknown as DocumentLayout,
            logo,
            ...(letterPaper !== undefined && { letterPaper }),
            ...(letterPaperFollowing !== undefined && { letterPaperFollowing }),
            ...(extraImages !== undefined && { extraImages }),
            ...(await ownFontInputs(context, input.layout)),
            report,
          };
          let bytes: Uint8Array | undefined;
          let drawing: Drawing | undefined;
          if (input.output === 'drawing') {
            if (options.renderer.draw === undefined) throw new Error('this renderer cannot make a drawing');
            drawing = await options.renderer.draw({ ...renderInput, ...(input.knownImages !== undefined && { knownImages: input.knownImages }) });
          } else {
            bytes = await options.renderer.render(renderInput);
          }
          const overflows = [...frameOverflows(report), ...extraOverflows(report, input.layout as unknown as DocumentLayout)].map((overflow) => ({ severity: 'warning' as const, code: 'content_overflows', path: overflow.path, subject: overflow.subject }));
          const grows = infoBlockGrows(report) ? [{ severity: 'warning' as const, code: 'content_grows', path: 'infoBlock.free', subject: 'infoBlock' }] : [];
          return { problems: [...problems, ...overflows, ...grows], areas, contentBase64: bytes === undefined ? null : encodeBase64(bytes), drawing: drawing ?? null, frames: report.frames, pageWidthMm: report.pageWidthMm || null, pageHeightMm: report.pageHeightMm || null, pageCount: report.pageCount, letterPaper: report.letterPaper === true };
        } catch (error) {
          throw new InvoicingError('render_failed', `The preview could not be rendered (${error instanceof Error ? error.message : String(error)}).`);
        }
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'layout.export',
      description:
        'Export a layout as a file to pass on (the current version of an own layout, or `marie_standard`, which takes the logo of the organization profile): ' +
        '`fileName` (`<layout name>.marie-layout.json`) and `contentBase64`, one UTF-8 JSON file with the layout data and its images (logo, letter paper, further images) as base64 with their sha256. ' +
        'No data of the organization is in it (no ids, no profile, no contact). **Own fonts are not put into the file** (passing a font file on is a matter of its licence): the file names them, ' +
        'and whoever imports it uses an own font of the same name or Inter instead. The file is read by layout.import, here or in another organization or installation.',
      input: z.object({ id: layoutRef }),
      output: z.object({ fileName: z.string(), contentBase64: z.string() }),
      scope: 'invoices:read',
      risk: 'read',
      auditOutput: (output) => ({ fileName: output.fileName, size: output.contentBase64.length }),
      handler: async (input, context) => {
        const { summary, layout } = await resolveRef(context, input.id);
        const image = async (fileId: string | null | undefined, read = logoOf): Promise<ExportImage | undefined> => {
          const found = await read(context, fileId);
          return found === undefined ? undefined : { bytes: found.bytes, mimeType: found.mimeType };
        };
        const extraImages: Record<string, ExportImage> = {};
        for (const [extraId, fileId] of Object.entries(alignedImages(layout, summary.extraImageFileIds))) {
          const found = await image(fileId);
          if (found !== undefined) extraImages[extraId] = found;
        }
        const fontNames: Record<string, { name: string; styles: string[] }> = {};
        for (const ref of ownFontRefsOf(layout)) {
          const font = await context.tx.get(FONT_STORE).get(ref.slice('own:'.length), { includeDeleted: true });
          if (font !== undefined) fontNames[ref] = { name: font.name, styles: stylesOf(font.files) };
        }
        const bytes = buildLayoutFile({
          name: summary.name,
          layout,
          exportedAt: context.now.toISOString(),
          logo: await image(summary.logoFileId),
          letterPaper: await image(summary.letterPaperFileId, letterPaperOf),
          letterPaperFollowing: await image(summary.letterPaperFollowingFileId, letterPaperOf),
          extraImages,
          fontNames,
        });
        return { fileName: layoutFileName(summary.name), contentBase64: encodeBase64(bytes) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'layout.import',
      description:
        'Make a new layout from a layout file (`contentBase64`: the bytes of a file made by layout.export, at most 25 MB; `name`: optional, else the name in the file; a name that is taken gets " (2)", " (3)" ...). ' +
        'The file is untrusted: it must be of the format `marie-layout` version 1 (`layout_file_unsupported` otherwise) with the expected shape (`layout_file_invalid`, also for a damaged or changed image: the checksum is checked); ' +
        'every image goes through the same checks as an upload of its purpose (type by content, size, pixels). The layout is checked as layout.update checks it, with THIS organization\'s statements, own fonts and images. ' +
        'With errors nothing is created and nothing is stored: `{ created: false, problems }`. Otherwise `created: true`, the new layout (version 1, never the standard, never an existing one overwritten) and the warnings in `problems`. ' +
        'Own fonts are not in a file: where the organization has an own font of exactly the named name it is used, else the layout takes Inter and `replacedFonts` lists the names.',
      input: z.object({ contentBase64: z.string().min(1).max(base64Length(MAX_LAYOUT_FILE_BYTES)), name: layoutName.optional() }),
      output: z.object({ created: z.boolean(), layout: summaryOutput.nullable(), replacedFonts: z.array(z.string()), problems: z.array(problemOutput) }),
      scope: 'invoices:write',
      risk: 'draft',
      inverse: 'layout.delete',
      auditInput: (input) => {
        const bytes = Buffer.from(input.contentBase64, 'base64');
        return { size: bytes.length, sha256: sha256Hex(bytes), ...(input.name !== undefined && { name: input.name }) };
      },
      handler: async (input, context) => {
        const file = parseLayoutFile(decodeBase64(input.contentBase64, MAX_LAYOUT_FILE_BYTES));
        const rawExtras = file.layout['extras'];
        if (Array.isArray(rawExtras) && rawExtras.length > LAYOUT_RANGES.extrasMax) {
          const own = new Map((await context.tx.get(FONT_STORE).list()).map((font) => [font.name, font.id]));
          const { layout, replacedFonts } = resolveFonts(withCurrentColumns(file.layout), file.fonts, own);
          const problems = await checkWith(context, layout, {
            hasLogo: file.files.logo !== undefined,
            extraImageIds: Object.keys(file.files.extraImages ?? {}),
            ...(file.files.letterPaper !== undefined && { paper: { hasFollowing: file.files.letterPaperFollowing !== undefined } }),
          });
          return { created: false, layout: null, replacedFonts, problems: problems.map((problem) => ({ ...problem })) };
        }
        // Every embedded file is checked as the upload of its purpose is, before anything is stored: a refused file leaves nothing behind.
        const verified = new Map<string, 'image/png' | 'image/jpeg'>();
        const checked = (embedded: { mimeType: string; contentBase64: string; sha256: string } | undefined, purpose: 'logo' | 'letter_paper', what: string): { bytes: Uint8Array; mimeType: string; fileName: string } | undefined => {
          if (embedded === undefined) return undefined;
          const bytes = embeddedBytes(embedded, purpose === 'letter_paper' ? MAX_LETTER_PAPER_BYTES : MAX_LOGO_BYTES, what);
          const key = `${embedded.sha256}:${purpose}`;
          let mimeType = verified.get(key) ?? (purpose === 'letter_paper' ? verified.get(`${embedded.sha256}:logo`) : undefined);
          if (mimeType === undefined) {
            mimeType = checkLogoBytes(bytes, purpose);
            verified.set(key, mimeType);
          }
          return { bytes, mimeType, fileName: what };
        };
        const logo = checked(file.files.logo, 'logo', 'logo');
        const paper = checked(file.files.letterPaper, 'letter_paper', 'letter-paper');
        const following = checked(file.files.letterPaperFollowing, 'letter_paper', 'letter-paper-following');
        const extras: Record<string, { bytes: Uint8Array; mimeType: string; fileName: string }> = {};
        const imageExtraIds = new Set(Object.keys(alignedImages(file.layout, Object.fromEntries(Object.keys(file.files.extraImages ?? {}).map((extraId) => [extraId, extraId])))));
        for (const [extraId, embedded] of Object.entries(file.files.extraImages ?? {})) {
          // A file of an id that is no image extra of the layout is dropped, as layout.update drops it.
          if (!imageExtraIds.has(extraId)) continue;
          extras[extraId] = checked(embedded, 'logo', `extra-${extraId}`) as { bytes: Uint8Array; mimeType: string; fileName: string };
        }
        const own = new Map((await context.tx.get(FONT_STORE).list()).map((font) => [font.name, font.id]));
        const { layout, replacedFonts } = resolveFonts(withCurrentColumns(file.layout), file.fonts, own);
        const ratio = (image: { bytes: Uint8Array } | undefined): number | undefined => {
          const size = image === undefined ? undefined : imageSize(image.bytes);
          return size === undefined ? undefined : size.height / size.width;
        };
        const problems = await checkWith(context, layout, {
          hasLogo: logo !== undefined,
          extraImageIds: Object.keys(extras),
          ...(paper !== undefined && { paper: { hasFollowing: following !== undefined, ratio: ratio(paper), followingRatio: ratio(following) } }),
        });
        if (layoutErrors(problems).length > 0) return { created: false, layout: null, replacedFonts, problems: problems.map((problem) => ({ ...problem })) };
        const store = async (image: { bytes: Uint8Array; mimeType: string; fileName: string } | undefined): Promise<string | null> =>
          image === undefined ? null : storeLogoFile(context, countries, image.bytes, image.mimeType, `${image.fileName}.${image.mimeType === 'image/png' ? 'png' : 'jpg'}`);
        const files = {
          logoFileId: await store(logo),
          letterPaperFileId: await store(paper),
          letterPaperFollowingFileId: await store(following),
          extraImageFileIds: Object.fromEntries(await Promise.all(Object.entries(extras).map(async ([extraId, image]) => [extraId, (await store(image)) as string] as const))),
        };
        const taken = (await context.tx.get(DOCUMENT_LAYOUT_STORE).list()).map((record) => record.name);
        const name = freeLayoutName(input.name ?? file.name, taken, BUILT_IN_NAME);
        const created = await context.tx.get(DOCUMENT_LAYOUT_STORE).create({ name, layout: layout as unknown as DocumentLayout, ...files });
        return { created: true, layout: summaryOf(created), replacedFonts, problems: problems.map((problem) => ({ ...problem })) };
      },
    }),
  );
}
