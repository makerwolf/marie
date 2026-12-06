/**
 * The key of a combination of the invoice mapping: the tax type of the document, its tax set (tax type `custom` only), its small-settlement flag and the tax rate
 * of the position. Shared by the issued invoices and the estimates of the old system, which use the same mapping.
 */
export const invoiceCombinationKey = (taxType: string, taxSetId: string | null, smallSettlement: boolean, rateBp: number): string => JSON.stringify([taxType, taxSetId, smallSettlement, rateBp]);
