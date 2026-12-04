/**
 * Reads a structured e-invoice from a file (ADR-0029, section 1): an XML file
 * (CII, UBL, ebInterface) or a PDF with an embedded XML file. A pure function
 * of the bytes; it never throws for a bad file. It is not a validator: schema
 * and Schematron rules are not applied, only the checks needed to trust its own
 * result (the VAT breakdown against the totals, net plus tax against gross).
 */
import { readCii } from './read-cii.js';
import { ebInterfaceVersion, hasOtherTaxes, readEbInterface } from './read-ebinterface.js';
import { readPdfAttachments, type PdfAttachment } from './read-pdf.js';
import type { ReadEInvoiceResult, ReadInvoice } from './read-types.js';
import { readUbl } from './read-ubl.js';
import { checkTotals, Collector, decodeXml, hasDoctype, parseXml, rootInfo, type Draft } from './read-xml.js';

export type {
  ReadAddress,
  ReadBuyer,
  ReadEInvoiceResult,
  ReadInvoice,
  ReadLine,
  ReadProblem,
  ReadSeller,
  ReadSyntax,
  ReadTotals,
  ReadVatBreakdown,
} from './read-types.js';

const CII_NAMESPACE = 'urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100';
const UBL_INVOICE_NAMESPACE = 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2';
const UBL_CREDIT_NOTE_NAMESPACE = 'urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2';

function isPdf(bytes: Uint8Array): boolean {
  // The header may follow a few bytes of junk; viewers accept it within the first kilobyte.
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
  return head.includes('%PDF-');
}

/** Reads one XML document; null when it is not a known e-invoice syntax. */
function readXml(bytes: Uint8Array): ReadInvoice | null {
  let xml: string;
  try {
    xml = decodeXml(bytes);
  } catch {
    return null;
  }
  const root = rootInfo(xml);
  if (root === null || hasDoctype(xml)) return null;

  let kind: 'cii' | 'ubl-invoice' | 'ubl-credit-note' | { ebinterface: string };
  if (root.local === 'CrossIndustryInvoice' && root.namespace === CII_NAMESPACE) kind = 'cii';
  else if (root.local === 'Invoice' && root.namespace === UBL_INVOICE_NAMESPACE) kind = 'ubl-invoice';
  else if (root.local === 'CreditNote' && root.namespace === UBL_CREDIT_NOTE_NAMESPACE) kind = 'ubl-credit-note';
  else {
    const version = root.local === 'Invoice' ? ebInterfaceVersion(root.namespace) : null;
    if (version === null) return null;
    kind = { ebinterface: version };
  }

  const tree = parseXml(xml);
  if (tree === null) return null;

  const problems = new Collector();
  let draft: Draft;
  let grossCheck = true;
  if (kind === 'cii') draft = readCii(tree, problems);
  else if (kind === 'ubl-invoice') draft = readUbl(tree, 'Invoice', problems);
  else if (kind === 'ubl-credit-note') draft = readUbl(tree, 'CreditNote', problems);
  else {
    draft = readEbInterface(tree, kind.ebinterface, problems);
    grossCheck = !hasOtherTaxes(tree);
  }

  checkTotals(draft, problems, { grossCheck });
  return { ...draft, container: 'xml', attachmentName: null, problems: problems.problems };
}

export interface ReadEInvoiceOptions {
  /**
   * Where the attachments of a PDF are read; default: pdfjs in this process. The server passes a variant that runs it in a
   * child process with a memory limit. When it throws, the result is "no e-invoice".
   */
  readonly readPdfAttachments?: (bytes: Uint8Array) => Promise<readonly PdfAttachment[]>;
}

export async function readEInvoice(bytes: Uint8Array, mimeType: string, options: ReadEInvoiceOptions = {}): Promise<ReadEInvoiceResult> {
  try {
    if (mimeType.toLowerCase().startsWith('image/')) return { found: false };
    if (isPdf(bytes)) {
      for (const attachment of await (options.readPdfAttachments ?? readPdfAttachments)(bytes)) {
        const invoice = readXml(attachment.bytes);
        if (invoice !== null) return { found: true, invoice: { ...invoice, container: 'pdf', attachmentName: attachment.name } };
      }
      return { found: false };
    }
    const invoice = readXml(bytes);
    return invoice === null ? { found: false } : { found: true, invoice };
  } catch {
    // The contract: a bad file is an answer, never an error.
    return { found: false };
  }
}
