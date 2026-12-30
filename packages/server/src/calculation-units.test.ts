import { LINE_UNITS } from '@marie/extraction';
import { UNITS } from '@marie/invoicing';
import { expect, it } from 'vitest';

it('the calculator knows the units of a document line, no more and no fewer', () => {
  expect([...LINE_UNITS]).toEqual([...UNITS]);
});
