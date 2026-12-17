// Fetches the two models of the local text recognition (ADR-0059) into a folder: fixed revisions, every file checked against its SHA-256.
// They are not in the repository. Runs once for a development checkout (`pnpm ocr:models`) and in its own stage of the Docker image.
// A file that is there and right is kept, so a second run needs no connection. Uses Node built-ins only: the image runs it before any install.
//
// Usage: node scripts/fetch-ocr-models.mjs [folder]   (default: .tools/ocr)
// MARIE_OCR_MANIFEST names another manifest file (tests); the real one is packages/extraction/ocr-models.json.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ATTEMPTS = 3;
const manifest = JSON.parse(await readFile(process.env.MARIE_OCR_MANIFEST ?? new URL('../packages/extraction/ocr-models.json', import.meta.url), 'utf8'));
const folder = resolve(process.argv[2] ?? join(fileURLToPath(new URL('..', import.meta.url)), '.tools', 'ocr'));
const isRight = (bytes, file) => bytes.byteLength === file.bytes && createHash('sha256').update(bytes).digest('hex') === file.sha256;

async function download(file) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(file.url, { signal: AbortSignal.timeout(120_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      // read as a stream and stopped as soon as more than the manifest says has arrived: nothing unbounded is buffered
      const chunks = [];
      let received = 0;
      for await (const chunk of response.body ?? []) {
        received += chunk.byteLength;
        if (received > file.bytes) throw new Error(`more than the expected ${file.bytes} bytes arrived`);
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks);
      if (!isRight(bytes, file)) throw new Error('the checksum does not match');
      return bytes;
    } catch (error) {
      if (attempt === ATTEMPTS) throw new Error(`${file.name} could not be fetched from ${file.url}: ${error instanceof Error ? error.message : error}`);
      await new Promise((done) => setTimeout(done, 2000 * attempt));
    }
  }
}

await mkdir(folder, { recursive: true });
for (const file of manifest.files) {
  const target = join(folder, file.name);
  const present = await readFile(target).catch(() => undefined);
  if (present !== undefined && isRight(present, file)) {
    console.log(`${file.name}: there`);
    continue;
  }
  const bytes = await download(file);
  // written under another name first (with this process's id): a half-written model never stands under the right name
  const temporary = `${target}.${process.pid}.part`;
  try {
    await writeFile(temporary, bytes);
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  console.log(`${file.name}: fetched (${(bytes.byteLength / 1e6).toFixed(1)} MB)`);
}
