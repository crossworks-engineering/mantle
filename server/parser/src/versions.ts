/**
 * What the parser can read with, for GET /healthz and the brain's health
 * screen: the reader and tool versions this image carries. Probed once (the
 * image does not change under a running container), each with a short
 * deadline, never throwing.
 */
import { createRequire } from 'node:module';
import os from 'node:os';
import { env } from '@mantle/config';
import { CAD_EE_DIR } from './cad';
import { mppConverterVersion } from './mpp';
import { runGroup } from './proc';

let probed: Promise<Record<string, string>> | null = null;

/** A package's version as the readers resolve it (from @mantle/files). */
function packageVersion(name: string): string | null {
  try {
    const fromFiles = createRequire(import.meta.resolve('@mantle/files/parser-wire'));
    return (fromFiles(`${name}/package.json`) as { version?: string }).version ?? null;
  } catch {
    return null;
  }
}

// `ezdwg_reader`: `ok`, or `missing` when this ezdwg is not our build and
// every DWG is refused (the one rule, cad/ee/dwg_read.py `reads_dwg`).
const PY_VERSIONS = [
  'import sys, importlib.metadata as m',
  "print('python', sys.version.split()[0])",
  "for p in ('ezdxf', 'ezdwf', 'ezdwg', 'ezdgn', 'matplotlib', 'pdfplumber', 'pypdfium2'):",
  '    try: print(p, m.version(p))',
  '    except Exception: pass',
  'sys.path.insert(0, sys.argv[1])',
  'import dwg_read',
  "print('ezdwg_reader', dwg_read.reader_state())",
].join('\n');

async function probe(): Promise<Record<string, string>> {
  const out: Record<string, string> = { bun: process.versions.bun ?? '?' };
  for (const name of ['@firecrawl/anydoc', 'pdfjs-dist', 'exceljs', 'mammoth']) {
    const v = packageVersion(name);
    if (v) out[name.replace(/^@[^/]+\//, '')] = v;
  }
  const py = await runGroup(env('PARSER_PYTHON') ?? 'python3', ['-c', PY_VERSIONS, CAD_EE_DIR], {
    timeoutMs: 15_000,
    stdout: true,
  });
  for (const line of py.stdout.split('\n')) {
    const [k, v] = line.trim().split(/\s+/);
    if (k && v) out[k] = v;
  }
  const ff = await runGroup('ffmpeg', ['-version'], { timeoutMs: 10_000, stdout: true });
  // "ffmpeg version 7.1.1-1 Copyright ..." -> "7.1.1-1"
  const ffv = ff.code === 0 ? ff.stdout.split('\n')[0]?.split(/\s+/)[2] : undefined;
  if (ffv) out.ffmpeg = ffv;
  // The page windows' cutter and the local OCR (docs/parser.md).
  // "qpdf version 11.3.0" -> "11.3.0"; "tesseract 5.3.0" -> "5.3.0".
  const qp = await runGroup('qpdf', ['--version'], { timeoutMs: 10_000, stdout: true });
  const qpv = qp.code === 0 ? qp.stdout.split('\n')[0]?.split(/\s+/)[2] : undefined;
  if (qpv) out.qpdf = qpv;
  const ts = await runGroup('tesseract', ['--version'], { timeoutMs: 10_000, stdout: true });
  const tsv = ts.code === 0 ? ts.stdout.split('\n')[0]?.split(/\s+/)[1] : undefined;
  if (tsv) out.tesseract = tsv;
  // The Project converter (./mpp.ts): "mpxj 16.11.0" -> "16.11.0".
  const mpxj = await mppConverterVersion(os.tmpdir());
  if (mpxj) out.mpxj = mpxj.split(' ')[1] ?? '';
  return out;
}

/** The versions, probed on first use and kept. */
export function probeVersions(): Promise<Record<string, string>> {
  probed ??= probe();
  return probed;
}
