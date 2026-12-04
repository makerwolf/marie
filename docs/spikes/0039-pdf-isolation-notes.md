# Notes: PDFs are parsed in a single-use child process

2026-12-04. Context: [CODE_REVIEW.md](../CODE_REVIEW.md) section 4 (finding 7 and the open item "Parse PDFs in a worker with a memory limit"), [ARCHITECTURE.md](../ARCHITECTURE.md) 8, [ADR-0029](../adr/0029-structured-e-invoices-as-receipts.md), [ADR-0030](../adr/0030-model-extraction.md).

## The problem

The server parsed hostile PDFs with pdfjs in its own process, at four places: the attachments of a PDF (`readPdfAttachments`, during `receipt.capture`), the text lines (`extractTextLines`), the layout (`extractLayout`) and the page rendering of the vision extractor (`openPdf`, `renderPdfPageOf`). A decompression bomb (1 MB inflating to 1 GB) takes the process down, and with it every other request. A 622-line second PDF parser (`pdf-streams.ts`) tried to refuse the plain case before pdfjs inflated it; it could not see every way a stream can be built.

## Measured (spike of 2026-12-04)

- A `worker_threads` Worker with `resourceLimits` does not hold: inflated data lives in ArrayBuffers outside the V8 heap, and the process reached 3.7 GB. No worker thread.
- A forked child whose RSS the parent polls every 25 ms and SIGKILLs above the limit stops the bomb: with a limit of 512 MB it was killed at 527 MB after 0.3 s. RSS grows about 1.3 GB/s; the overshoot is 20 to 70 MB.
- Start of a child with pdfjs imported: 60 to 160 ms; a normal PDF takes about 35 ms more. So there is no warm pool: one fresh child per call.
- In the image (`node:24-bookworm-slim`, `cap_drop: ALL`, user `node`, 512 MB cgroup) the child can write `1000` to `/proc/self/oom_score_adj`, and the kernel then kills the child while the parent survives.
- `getAttachments()` of pdfjs 6 does not inflate; `getAttachmentContent()` does.

## Design

- `@marie/isolate` (`packages/isolate`, no MARIE dependency). Parent: `createRunner({ entry, ... }).run(task, payload, limits?)` forks the entry with `serialization: 'advanced'` and `--max-old-space-size=256`, sends one task and waits. It enforces the memory limit (RSS of the child: `/proc/<pid>/statm` every 25 ms on Linux, an asynchronous `ps -o rss= -p` every 100 ms elsewhere), a wall-clock timeout (30 s), and the size of the result (64 MB; the child serialises its result with `v8.serialize` and refuses to send a larger one). The child is always SIGKILLed and reaped afterwards. At most two children run at once, the rest queue. `stop()` kills running children, rejects queued calls and refuses new ones. Errors are `IsolateError` with the code `memory_limit`, `timeout`, `crashed`, `result_too_large`, plus `task_failed` (the handler threw: a PDF that cannot be opened) and `stopped`. The child gets an empty environment, so it holds none of the server's secrets, and no stdout or stderr.
- Child side: `runChild(handlers)` writes `1000` to `/proc/self/oom_score_adj` (Linux, best effort), handles exactly one task and exits.
- The child entry is `packages/server/src/pdf-child.ts` (the server composes). It has three handlers: `attachments` (`readPdfAttachments` of `@marie/einvoice`), `text` (text lines and layout of `@marie/extraction` in one pass over the document, `readPdfText`) and `render` (PNG pages, `renderPdf`). Each package is imported by the handler that needs it.
- `@marie/einvoice` and `@marie/extraction` keep plain in-process functions (the bench and the tests call them). `readEInvoice(bytes, mimeType, { readPdfAttachments })` and `createOllamaVision({ pdf })` (a `PdfProcessor` port: `render`, `text`) take the isolated variant; the default is in process. Only `@marie/server` wires them (`pdf-isolation.ts`).
- The vision extractor used to open the PDF once and render its pages lazily. It now asks the port twice per document: once for the pages, once for the text evidence, so two children per document. `extractTextLines` and `extractLayout` are not called by the server any more (the text evidence comes from `readPdfText`); they stay for the bench.
- Failure: when isolation fails while reading an e-invoice, `readEInvoice` answers "no e-invoice" and the server logs one line with the code only. In extraction an isolation error is a failed run, as other extraction errors are.
- `readPdfAttachments` keeps its size checks after decoding (`MAX_ATTACHMENT_BYTES`, the total, the count). `pdf-streams.ts` and `verifyPdfEmbeddedFiles` are removed.
- Settings: `MARIE_PDF_MEMORY_MB` (default 512, 64 to 8192). `deploy/compose.yaml` limits the `marie` container to `MARIE_MEMORY_LIMIT` (default 2g) as the backstop.

## Tests

- `packages/isolate/src/runner.test.ts`: a tiny child (`test-child.mjs`) that fills Buffers is killed with `memory_limit`; a sleeper hits `timeout`; an oversized result, a killed child and an exit give `result_too_large` and `crashed`; five calls run two at a time; `stop()`.
- `packages/server/src/pdf-isolation.test.ts`: through the real PDF child, a bomb built at test time (512 MB of spaces, deflated while they are produced, about 2 MB) once as an embedded `factur-x.xml` and once as a page content stream, with a limit of 128 MB: `memory_limit` for `attachments`, `text` and `render`, and the test process does not grow by the size of the bomb. A real hybrid invoice reads through the isolated path with the same attachment as in process.
- The tests that need the compiled child (`dist/pdf-child.js`) run after `tsc -b`, which `pnpm check`, `pnpm test` and `pnpm test:db` all run first. A bare `vitest run` without a build fails the first test of the file with a clear message; the `receipt.capture` tests would then see "no e-invoice".

## Known limits

- The poll reads RSS every 25 ms: a child can overshoot the limit by 20 to 70 MB before it is killed (measured), more on a slow machine. The container limit and the child's `oom_score_adj` are the backstop.
- Outside Linux there is no OOM backstop (the score is not set), and the poll is a `ps` process every 100 ms, so the overshoot is larger. That is fine for development; the production target is Linux.
- Page size is taken as 4096 bytes for `/proc/<pid>/statm`; a kernel with 64 KB pages would read the memory 16 times too small. Not handled.
- Images are not covered: JPEG and PNG are decoded in the server process (`prepareImage`, `loadImage`), with the dimension checks of `render.ts` only.
- XML (`fast-xml-parser`) and camt statements are still parsed in the server process.
- Not tried: whether the kernel really prefers the child over the server when the server itself is large; the test in the image used a small server.
- Never tried on the real VM (Proxmox).
- A legitimate PDF above the memory limit counts as "no e-invoice" at capture; the log line says `memory_limit`.
- Cost: every captured PDF starts one child (about 100 to 200 ms), and the vision extractor two per document. Two children at once at most; with a busy extraction a capture waits behind them.
- The child's heap is limited to 256 MB (`--max-old-space-size`); a PDF whose parse needs more JavaScript heap fails with `crashed`.
