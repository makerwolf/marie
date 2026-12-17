/**
 * `joint`: the rules over the text layer of a PDF and the local model read the same document and are merged per field with `mergeReadings` (ADR-0060 slice 3), as the
 * server does when a model is set up. The supplier's name is the model's (the benchmark has no books, so there is no name from a VAT id). A model that fails on a document
 * leaves the values of the rules, as in the server; a document that is no PDF is read by the model alone.
 */
import { JOINT_VERSION, mergeReadings, rulesUseful, type TextOfDocument } from '@marie/extraction';
import type { Extractor, ExtractorInput } from '../extractor.js';
import type { Prediction } from '../schema.js';

/**
 * `readText` reads the text of a document once (a text layer or the recognition, `readDocumentText`); the same promise goes to the rules and to the model's check of its values,
 * as the server's job does. Absent: each reads for itself (a text layer only).
 */
export function createJointExtractor(model: Extractor, rules: Extractor, readText?: (file: ExtractorInput) => Promise<TextOfDocument | null>): Extractor {
  return {
    id: 'joint',
    version: `${rules.version}+${model.version}+${JOINT_VERSION}`,
    location: model.location,
    ...(model.prepare !== undefined && { prepare: () => model.prepare?.() as Promise<void> }),
    describe: () => ({ jointVersion: JOINT_VERSION, rules: rules.describe?.() ?? {}, model: model.describe?.() ?? {} }),
    async extract(file: ExtractorInput): Promise<Prediction> {
      // one reading of the text per document, started beside the model's call
      const shared = readText === undefined ? undefined : { text: readText(file) };
      // the rules read that text (a text PDF, a scan or a photo when the recognition is there); what cannot be read gives nothing
      const readRules = (input: ExtractorInput): Promise<Prediction> =>
        (file.mimeType === 'application/pdf' || shared !== undefined ? rules.extract(input, shared) : Promise.resolve<Prediction>({ fields: {} })).catch((): Prediction => ({ fields: {} }));
      let read: Prediction;
      try {
        read = await model.extract(file, shared);
      } catch (error) {
        const text: Prediction = await readRules(file);
        // the model failed: what the rules read stands (without their guess of the name) when it is useful (`rulesUseful`), as on the server; else it is the model's failure
        const { supplierName: _name, ...fields } = text.fields;
        if (!rulesUseful(fields)) throw error;
        return { fields };
      }
      return mergeReadings(await readRules(file), read);
    },
  };
}
