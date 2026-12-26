import { storeKey } from '@marie/core';

export const ASSET_STATES = ['draft', 'active', 'void'] as const;
export type AssetState = (typeof ASSET_STATES)[number];

export const DEPRECIATION_METHODS = ['straight_line'] as const;
export type DepreciationMethod = (typeof DEPRECIATION_METHODS)[number];

/** What a person (or agent) says about a receipt line that is capitalised. */
export interface AssetChoice {
  readonly designation: string;
  /** Key of an asset class of the country module. */
  readonly assetClass: string;
  /** The day the asset is put into service; the year of it starts the depreciation. */
  readonly inServiceDate: string;
  /** Useful life in whole years. */
  readonly usefulLifeYears: number;
  /** Address of the supplier, if the person wants it in the register; the receipt has none. */
  readonly supplierAddress?: string | null | undefined;
}

/** `returned`: the purchase was undone, the asset went back to the supplier, who pays the price back. */
export const DISPOSAL_KINDS = ['sold', 'scrapped', 'returned', 'withdrawn'] as const;
export type DisposalKind = (typeof DISPOSAL_KINDS)[number];

/** The disposal of an asset (ADR-0028 section 4). */
export interface AssetDisposal {
  readonly date: string;
  readonly kind: DisposalKind;
  /** Recorded for the register only: the income of a sale is booked by an invoice or a bank movement on the sale proceeds category, the refund of a returned asset as a negative expense on the category of the book value. */
  readonly proceeds: number;
  /** What was left of the cost on the disposal date, after the depreciation of the disposal year; it went to the expense category for disposed assets (`AssetRules.bookValueDisposedCategoryKey`). */
  readonly bookValue: number;
  /** The depreciation entry of the disposal year that the disposal posted; null when none was due or one already stood. */
  readonly depreciationEntryId: string | null;
  /** The entry of the book value; null when the book value was nil. */
  readonly bookValueEntryId: string | null;
}

export interface FixedAsset {
  readonly id: string;
  readonly designation: string;
  readonly assetClass: string;
  /** Copied from the receipt when the asset was made; later changes of the receipt (it is frozen) do not reach it. */
  readonly supplierName: string | null;
  readonly supplierAddress: string | null;
  readonly acquisitionDate: string;
  readonly inServiceDate: string;
  /** Minor units of the base currency: net plus input tax that is not deductible. */
  readonly cost: number;
  readonly usefulLifeYears: number;
  readonly method: DepreciationMethod;
  /** Null for an asset taken over from another system (slice 4). */
  readonly receiptId: string | null;
  /** Position of the receipt line, from 1. */
  readonly receiptLine: number | null;
  /** The entry holding the cost; null once a draft was discarded (state `void`). */
  readonly journalEntryId: string | null;
  readonly state: AssetState;
  /** Slice 3: set by `asset.dispose`, cleared by `asset.undo_disposal`. */
  readonly disposal: AssetDisposal | null;
  /** Slice 4: the carry-over date and the remaining value taken over on it (as filed), and the remaining life the person typed, in half years (null: derived). */
  readonly carriedOver: { readonly on: string; readonly value: number; readonly remainingLifeHalfYears: number | null } | null;
  /** Slice 4: the proposal of the import this asset was made from. */
  readonly importCandidateKey: string | null;
  readonly createdAt: string;
}

/** An asset of the old system, entered with its remaining value on the carry-over date (ADR-0027 section 4). */
export interface NewTakenOverAsset {
  /** Made by the caller, so that the opening entry can point at the asset before it exists. */
  readonly id: string;
  readonly designation: string;
  readonly assetClass: string;
  readonly supplierName: string | null;
  readonly supplierAddress: string | null;
  readonly acquisitionDate: string;
  readonly inServiceDate: string;
  readonly cost: number;
  readonly usefulLifeYears: number;
  readonly receiptId: string | null;
  readonly carriedOverOn: string;
  readonly carriedOverValue: number;
  readonly remainingLifeHalfYears: number | null;
  readonly importCandidateKey: string | null;
  /** The opening entry (a draft or posted); null when the remaining value is 0. */
  readonly journalEntryId: string | null;
}

/** An asset position of a voucher the old system marked as an asset (ADR-0028 slice 4): a proposal for taking over. */
export interface AssetCandidateRow {
  readonly key: string;
  readonly receiptId: string;
  readonly position: number;
  readonly description: string;
  /** Net amount of the position as the old system booked it, in the currency of the receipt. */
  readonly net: number;
  readonly currency: string | null;
  readonly date: string | null;
  readonly supplierName: string | null;
  readonly documentNumber: string | null;
  /** What the old system's asset register said about the position (`import.set_asset_details`); null when nothing was stored. */
  readonly oldSystem: AssetOldSystemDetails | null;
}

/** The details of the old system's asset register for a proposal. They prefill the form; nothing is booked from them. Money in minor units. */
export interface AssetOldSystemDetails {
  readonly designation: string | null;
  readonly assetNumber: string | null;
  readonly acquisitionDate: string | null;
  readonly cost: number | null;
  /** 0: written off at once. */
  readonly usefulLifeYears: number | null;
  readonly saleDate: string | null;
  /** On the cut-over date of the import. */
  readonly remainingValue: number | null;
}

/** The supplier of an asset by a contact of the organization. */
export interface AssetSupplier {
  readonly name: string;
  readonly address: string | null;
}

export interface NewFixedAsset {
  readonly designation: string;
  readonly assetClass: string;
  readonly supplierName: string | null;
  readonly supplierAddress: string | null;
  readonly acquisitionDate: string;
  readonly inServiceDate: string;
  readonly cost: number;
  readonly usefulLifeYears: number;
  readonly receiptId: string;
  readonly receiptLine: number;
  /** The entry that holds the cost (a draft, or posted when the booking posts at once). */
  readonly journalEntryId: string;
}

export interface AssetFilter {
  readonly states?: readonly AssetState[] | undefined;
}

/** A depreciation entry that stands on the books: posted, an entry of source `fixed_asset` for the asset, not a reversal, not reversed. */
export interface DepreciationInForce {
  readonly assetId: string;
  readonly entryId: string;
  readonly entryDate: string;
  readonly sequenceNo: number;
  /** Minor units: the debit on the depreciation category. */
  readonly amount: number;
}

export interface AssetRepository {
  /** The state of the new asset follows the entry: `draft` for a draft entry, `active` for a posted one. */
  create(input: NewFixedAsset): Promise<FixedAsset>;
  get(id: string): Promise<FixedAsset | undefined>;
  /** Oldest first. */
  list(filter: AssetFilter): Promise<readonly FixedAsset[]>;
  /** Every depreciation entry in force (all assets, all years), oldest first. */
  depreciationInForce(): Promise<readonly DepreciationInForce[]>;
  /** Sets the disposal of an active asset that has none (the database refuses any other change of the disposal fields). */
  setDisposal(id: string, disposal: AssetDisposal): Promise<FixedAsset>;
  /** Clears the disposal (asset.undo_disposal). */
  clearDisposal(id: string): Promise<FixedAsset>;
  /** Slice 4: makes an asset taken over from the old system; `active` where its remaining value is 0 (no entry), else the state follows the entry. */
  createTakenOver(input: NewTakenOverAsset): Promise<FixedAsset>;
  /** Slice 4: voids a taken-over asset without an entry (remaining value 0); one with an entry is voided by reversing the entry. */
  voidWithoutEntry(id: string): Promise<FixedAsset>;
  /** Slice 4: name and address of a contact, for the supplier of a taken-over asset. */
  supplierOfContact(contactId: string): Promise<AssetSupplier | undefined>;
  /** Slice 4: the positions the old system marked as assets, of the receipts imported as booked; oldest first. */
  candidates(): Promise<readonly AssetCandidateRow[]>;
  /** Slice 4: the keys of the proposals a person dismissed. */
  dismissedCandidates(): Promise<ReadonlySet<string>>;
  /** The stored details of the old asset register for those of the keys that have any. */
  candidateDetails(keys: readonly string[]): Promise<ReadonlyMap<string, AssetOldSystemDetails>>;
  /** Stores or replaces the details of one key. */
  saveCandidateDetails(key: string, details: AssetOldSystemDetails): Promise<void>;
  dismissCandidate(key: string): Promise<void>;
  undismissCandidate(key: string): Promise<void>;
}

/** An empty register for tests that do not look at assets. */
export class InMemoryAssetRepository implements AssetRepository {
  readonly #details = new Map<string, AssetOldSystemDetails>();
  candidateDetails(keys: readonly string[]): Promise<ReadonlyMap<string, AssetOldSystemDetails>> {
    return Promise.resolve(new Map(keys.flatMap((key) => { const found = this.#details.get(key); return found === undefined ? [] : [[key, found] as const]; })));
  }
  saveCandidateDetails(key: string, details: AssetOldSystemDetails): Promise<void> {
    this.#details.set(key, details);
    return Promise.resolve();
  }
  create(): Promise<FixedAsset> {
    return Promise.reject(new Error('InMemoryAssetRepository does not create assets.'));
  }
  get(): Promise<FixedAsset | undefined> {
    return Promise.resolve(undefined);
  }
  list(): Promise<readonly FixedAsset[]> {
    return Promise.resolve([]);
  }
  depreciationInForce(): Promise<readonly DepreciationInForce[]> {
    return Promise.resolve([]);
  }
  setDisposal(): Promise<FixedAsset> {
    return Promise.reject(new Error('InMemoryAssetRepository does not dispose of assets.'));
  }
  clearDisposal(): Promise<FixedAsset> {
    return Promise.reject(new Error('InMemoryAssetRepository does not dispose of assets.'));
  }
  createTakenOver(): Promise<FixedAsset> {
    return Promise.reject(new Error('InMemoryAssetRepository does not take over assets.'));
  }
  voidWithoutEntry(): Promise<FixedAsset> {
    return Promise.reject(new Error('InMemoryAssetRepository does not take over assets.'));
  }
  supplierOfContact(): Promise<AssetSupplier | undefined> {
    return Promise.resolve(undefined);
  }
  candidates(): Promise<readonly AssetCandidateRow[]> {
    return Promise.resolve([]);
  }
  dismissedCandidates(): Promise<ReadonlySet<string>> {
    return Promise.resolve(new Set());
  }
  dismissCandidate(): Promise<void> {
    return Promise.reject(new Error('InMemoryAssetRepository does not take over assets.'));
  }
  undismissCandidate(): Promise<void> {
    return Promise.reject(new Error('InMemoryAssetRepository does not take over assets.'));
  }
}

export const ASSET_STORE = storeKey<AssetRepository>('asset');
