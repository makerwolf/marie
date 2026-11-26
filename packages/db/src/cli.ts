#!/usr/bin/env node
/** `node dist/cli.js migrate`: applies the migrations as the owner role given in MARIE_DATABASE_OWNER_URL. */
import { migrate } from './migrate.js';

const [command] = process.argv.slice(2);
const url = process.env['MARIE_DATABASE_OWNER_URL'];

if (command !== 'migrate' || url === undefined || url === '') {
  console.error('Usage: MARIE_DATABASE_OWNER_URL=postgres://marie_owner:...@host/db node dist/cli.js migrate');
  process.exit(2);
}

try {
  const result = await migrate({ connectionString: url, log: (message) => console.log(message) });
  console.log(`${result.applied.length} applied, ${result.alreadyApplied.length} already applied.`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
