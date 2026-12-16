/** From the output of the recognition model to text (CTC, best path), and its character list. */

/** The text of a line, how sure the model was of its characters (mean, 0 to 1), and where each character ends and starts. */
export interface ReadLine {
  readonly text: string;
  readonly confidence: number;
  /** Centre of each character as a share of the width of the line, 0 to 1. */
  readonly centres: readonly number[];
}

/**
 * The characters of the recognition model from its `inference.yml` (`PostProcess.character_dict`), in order. A reader for exactly this block,
 * not for YAML: one entry per line, plain or in single quotes (`''''` is an apostrophe).
 */
export function charactersOf(configuration: string): string[] {
  const lines = configuration.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === 'character_dict:');
  if (start < 0) throw new Error('the recognition model has no character list');
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const entry = /^\s*- (.+)$/.exec(line)?.[1];
    if (entry === undefined) break;
    const quoted = /^'(.*)'$/.exec(entry)?.[1];
    out.push(quoted === undefined ? entry : quoted.replaceAll("''", "'"));
  }
  if (out.length === 0) throw new Error('the character list of the recognition model is empty');
  return out;
}

/**
 * Greedy CTC: per step the likeliest class; repeats are one character, class 0 is "nothing". The classes after it are the characters in order
 * and, last, the space.
 */
export function decodeCtc(scores: Float32Array, steps: number, classes: number, characters: readonly string[]): ReadLine {
  if (classes !== characters.length + 2) throw new Error('the character list does not fit the recognition model');
  let text = '';
  let sum = 0;
  let count = 0;
  let previous = 0;
  const centres: number[] = [];
  for (let t = 0; t < steps; t++) {
    let best = 0;
    let score = -Infinity;
    for (let c = 0; c < classes; c++) {
      const value = scores[t * classes + c] as number;
      if (value > score) {
        score = value;
        best = c;
      }
    }
    if (best !== 0 && best !== previous) {
      const character = best === classes - 1 ? ' ' : (characters[best - 1] as string);
      text += character;
      for (let i = 0; i < character.length; i++) centres.push((t + 0.5) / steps);
      sum += score;
      count += 1;
    }
    previous = best;
  }
  return { text, confidence: count === 0 ? 0 : sum / count, centres };
}
