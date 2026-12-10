/**
 * The `.dclg` of a mixed PDF after a read of it (docs/pipelines.md, "The
 * DocLang writer"): the upload build (the extract, gates.ts) and each run
 * of a pipeline on the file (pipeline-run.ts) end here. No model: the core
 * writes the file from the PDF's own read (@mantle/content doclang-file.ts),
 * and a new version only when the bytes change. Never throws: a failed
 * write is a word for the trace, and the next read writes it again.
 */
import { writeDoclangOfPdf } from '@mantle/content/doclang-file';
import { errorMessage } from '@mantle/std';

/** What the write did, for a trace: `written`, `same` (the same bytes),
 *  `failed: <why>`, or null (no mixed book, or no PDF). */
export async function doclangAfterRead(
  ownerId: string,
  file: { id: string; ext: string; sha256: unknown },
): Promise<string | null> {
  if (file.ext !== 'pdf' || typeof file.sha256 !== 'string') return null;
  try {
    const w = await writeDoclangOfPdf({ ownerId, pdfId: file.id, sha256: file.sha256 });
    return w === null ? null : w.written ? 'written' : 'same';
  } catch (err) {
    return `failed: ${errorMessage(err)}`;
  }
}
