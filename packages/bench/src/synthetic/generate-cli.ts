#!/usr/bin/env node
/** Rebuilds packages/bench/fixtures/synthetic (or the directory given as the first argument). */
import { join, resolve } from 'node:path';
import { SYNTHETIC_SEED, writeSyntheticSet } from './generate.js';

const argument = process.argv.slice(2).find((a) => a !== '--');
const base = process.env['INIT_CWD'] ?? process.cwd();
const directory = argument === undefined ? join(import.meta.dirname, '..', '..', '..', 'fixtures', 'synthetic') : resolve(base, argument);
const documents = await writeSyntheticSet(directory);
console.log(`Wrote ${documents.length} synthetic documents (seed ${SYNTHETIC_SEED}) to ${directory}`);
