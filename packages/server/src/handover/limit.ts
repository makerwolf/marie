/**
 * How many handover plans are made at once. A plan holds every table and the asset register PDFs in memory (and a download keeps it while the ZIP
 * streams), so a few people asking for packages at the same moment, or one agent-like caller looping over `handover.preview`, could use up the
 * server's memory. A caller that finds no free place is refused at once (it does not wait: waiting would hold a database connection too).
 */
import { DomainError } from '@marie/core';

/** Plans at once, for the whole process. */
export const MAX_HANDOVER_PLANS = 2;

export class HandoverSlots {
  readonly #max: number;
  #active = 0;

  constructor(max: number = MAX_HANDOVER_PLANS) {
    this.#max = max;
  }

  get active(): number {
    return this.#active;
  }

  /** Takes a place and returns what frees it (safe to call twice), or `undefined` when none is free. */
  tryAcquire(): (() => void) | undefined {
    if (this.#active >= this.#max) return undefined;
    this.#active += 1;
    let freed = false;
    return () => {
      if (freed) return;
      freed = true;
      this.#active -= 1;
    };
  }
}

/** The places of this process, shared by the preview command and the download route. Tests pass their own. */
export const handoverSlots = new HandoverSlots();

export const handoverBusy = (): DomainError => new DomainError('handover_busy', 'Other handover packages are being made at the moment. Try again in a minute.');
