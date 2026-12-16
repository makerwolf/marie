/**
 * `joint`: the rules over the text layer of a PDF and the local model read the same document and are merged per field with `mergeReadings` (ADR-0060 slice 3), as the
 * server does when a model is set up. The supplier's name is the model's (the benchmark has no books, so there is no name from a VAT id). A model that fails on a document
 * leaves the values of the rules, as in the server; a document that is no PDF is read by the model alone.
 */
import { JOINT_VERSION, mergeReadings } from '@marie/extraction';
import type { Extractor, ExtractorInput } from '../extractor.js';
import type { Prediction } from '../schema.js';

export function createJointExtractor(model: Extractor, rules: Extractor): Extractor {
  return {
    id: 'joint',
    version: `${rules.version}+${model.version}+${JOINT_VERSION}`,
    location: model.location,
    ...(model.prepare !== undefined && { prepare: () => model.prepare?.() as Promise<void> }),
    describe: () => ({ jointVersion: JOINT_VERSION, rules: rules.describe?.() ?? {}, model: model.describe?.() ?? {} }),
    async extract(file: ExtractorInput): Promise<Prediction> {
      const text: Prediction = file.mimeType === 'application/pdf' ? await rules.extract(file).catch((): Prediction => ({ fields: {} })) : { fields: {} };
      let read: Prediction;
      try {
        read = await model.extract(file);
      } catch (error) {
        // the model failed: what the rules read stands (without their guess of the name), as on the server; no values at all is the model's failure
        const { supplierName: _name, ...fields } = text.fields;
        if (Object.keys(fields).length === 0) throw error;
        return { fields };
      }
      return mergeReadings(text, read);
    },
  };
}
