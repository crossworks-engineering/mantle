/**
 * Document → plain text, dispatched by extension: the brain's one entry,
 * shared by the extractor (durable index) and the conversational attachment
 * helper (live answer) so document handling stays identical wherever a file
 * enters.
 *
 * Nothing here opens a document. Four routes:
 *   1. Plain text formats (TEXT_EXTS: txt, md, csv, json, yaml): decoded as
 *      UTF-8 in this process. Reading a string is not parsing. Code, config
 *      and logs (CODE_EXTS) the same, with a binary guard (./code-text.ts).
 *   2. DWG, DXF and DGN: the parser's CAD tier, through ./dwg.ts (the one
 *      exchange the digest, the registry workbook and the render share).
 *   3. Every other readable format: the parser service (server/parser,
 *      packages/files/src/read-document.ts), through the one parser client.
 *   4. A format the core has no text route for (`parserRouteForExt` is
 *      'none'), when the caller gives the file's Reader (`reader`: the
 *      `text` of its run, packages/content reader-passes.ts). Where the core
 *      has a route, the core's text stands and `reader` is not called
 *      (docs/pipelines.md, "Text and pictures from every Reader").
 *
 * Throws on a failed read so callers can tell a real failure apart from a
 * genuinely-empty file: the parser client's typed ParserError
 * (./parser-client.ts), whose `retryable` and `terminal` say what to do
 * next. Returns '' for an extension no reader takes; the caller (the
 * extractor) treats '' as the honest "no_text_layer" / "no_parser" skip.
 */

import { editionFeature } from '@mantle/config';
import { readCodeText } from './code-text';
import {
  CODE_EXTS,
  INGESTABLE_EXTS,
  isCadExt,
  isEnterpriseDrawingExt,
  parserRouteForExt,
  TEXT_EXTS,
} from './slug';

export async function parseDocumentBytes(
  bytes: Buffer,
  ext: string,
  reader?: (bytes: Buffer) => Promise<string>,
): Promise<string> {
  const e = ext.toLowerCase();
  if (reader && parserRouteForExt(e) === 'none') return reader(bytes);
  if (TEXT_EXTS.has(e)) return bytes.toString('utf8');
  if (CODE_EXTS.has(e)) return readCodeText(bytes, e);
  // The drawing readers are the Enterprise Edition's (switch `cad`): off,
  // a drawing has no text here and nothing of theirs loads.
  if (isEnterpriseDrawingExt(e) && !editionFeature('cad')) return '';
  // CAD drawings (DWG, DXF, DGN): a sniff miss returns '' (the hollow skip);
  // a failed exchange throws the parser's typed error.
  if (isCadExt(e)) return (await import('./dwg')).parseCadFile(bytes, e);
  if (!INGESTABLE_EXTS.has(e)) return '';
  return (await import('./parser-client')).parserText(bytes, e);
}
