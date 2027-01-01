#!/usr/bin/env node
// Generate THIRD-PARTY-NOTICES.md from the installed production dependency tree.
//
// Mantle ships under a dual license (FSL-1.1-MIT + Commercial — see LICENSE.md /
// LICENSE-COMMERCIAL.md). This script collects the licenses of every *production*
// dependency so the distributed product is fully attributed, as those upstream
// licenses (MIT, Apache-2.0, BSD, ISC, LGPL, …) require.
//
// Source of truth is `bun pm licenses --json --prod`, enriched with the verbatim
// LICENSE text read straight from each package's install directory. Re-run after any
// dependency change:  bun run licenses:notices
//
// Usage: node scripts/generate-notices.mjs [--out <path>] [--dev]

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

const argv = process.argv.slice(2);
const includeDev = argv.includes('--dev');
const outIdx = argv.indexOf('--out');
const outPath = outIdx !== -1 ? argv[outIdx + 1] : join(repoRoot, 'THIRD-PARTY-NOTICES.md');

/** Run `bun pm licenses` and parse its JSON, grouped by license id. */
function collectLicenses() {
  const args = ['pm', 'licenses', '--json'];
  if (!includeDev) args.push('--prod');
  const raw = execFileSync('bun', args, {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  return JSON.parse(raw);
}

/** Third-party files committed to this repo and shipped in the product
 *  outside any package, and system libraries the images install by name
 *  for our own code. */
const BUNDLED_ASSETS = [
  {
    name: 'Nunito Sans (font)',
    license: 'OFL-1.1',
    path: 'packages/content/assets/fonts/nunito-sans.woff2',
    licenseFile: 'packages/content/assets/fonts/nunito-sans-LICENSE.txt',
  },
  {
    name: 'diagram-design guides (cathrynlavery/diagram-design)',
    license: 'MIT',
    path: 'docs/diagram-guides/ (vendored, see its README)',
    licenseFile: 'docs/diagram-guides/LICENSE',
  },
  {
    name: 'Impeccable design guide (pbakaus/impeccable)',
    license: 'Apache-2.0',
    path: 'docs/design-guide/ (vendored, see its README and NOTICE.md)',
    licenseFile: 'docs/design-guide/LICENSE',
  },
  {
    name: 'LibTIFF (Debian package libtiff6)',
    license: 'libtiff',
    path: 'the parser image (Dockerfile), read by server/parser/cad/ee/drawing_raster.py',
    licenseFile: 'scripts/license-texts/libtiff.txt',
  },
  {
    name: 'qpdf (Debian package qpdf)',
    license: 'Apache-2.0',
    path: 'the parser image (Dockerfile), run by server/parser/src/pdf-split.ts',
    licenseFile: 'scripts/license-texts/Apache-2.0.txt',
  },
  {
    name: 'Tesseract OCR and its English data (Debian packages tesseract-ocr, tesseract-ocr-eng)',
    license: 'Apache-2.0',
    path: 'the parser image (Dockerfile), the local OCR of the CAD tier',
    licenseFile: 'scripts/license-texts/Apache-2.0.txt',
  },
  {
    name: 'CPython 3.15.3, the interpreter and standard library of the CAD tier (a python-build-standalone build, https://github.com/astral-sh/python-build-standalone, in the parser image)',
    license: 'PSF-2.0',
    path: 'the parser image (Dockerfile, cad-python), /opt/python',
    licenseFile: 'scripts/license-texts/python.txt',
  },
  {
    name: 'The libraries built into that CPython build: OpenSSL, SQLite, libffi, mpdecimal, bzip2, liblzma, Zstandard, zlib-ng, zlib, Expat, libuuid, libedit, ncurses',
    license:
      'Apache-2.0, blessing (public domain), MIT, BSD-2-Clause, bzip2-1.0.6, 0BSD, BSD-3-Clause, Zlib, X11',
    path: 'the parser image (Dockerfile, cad-python), /opt/python',
    licenseFile: 'scripts/license-texts/python-libs.txt',
  },
  {
    name: 'pdfplumber (Python, in the parser image)',
    license: 'MIT',
    path: 'the parser image (Dockerfile), the CAD venv',
    licenseFile: 'scripts/license-texts/pdfplumber.txt',
  },
  {
    name: 'pdfminer.six (Python, in the parser image)',
    license: 'MIT',
    path: 'the parser image (Dockerfile), the CAD venv',
    licenseFile: 'scripts/license-texts/pdfminer-six.txt',
  },
  {
    name: 'charset-normalizer (Python, in the parser image, for pdfminer.six)',
    license: 'MIT',
    path: 'the parser image (Dockerfile), the CAD venv',
    licenseFile: 'scripts/license-texts/MIT.txt',
  },
  {
    name: 'cryptography (Python, in the parser image, for pdfminer.six)',
    license: '(Apache-2.0 OR BSD-3-Clause)',
    path: 'the parser image (Dockerfile), the CAD venv',
    licenseFile: 'scripts/license-texts/Apache-2.0.txt',
  },
  {
    name: 'cffi (Python, in the parser image, for cryptography)',
    license: 'MIT',
    path: 'the parser image (Dockerfile), the CAD venv',
    licenseFile: 'scripts/license-texts/MIT.txt',
  },
  {
    name: 'pycparser (Python, in the parser image, for cffi)',
    license: 'BSD-3-Clause',
    path: 'the parser image (Dockerfile), the CAD venv',
    licenseFile: 'scripts/license-texts/BSD-3-Clause.txt',
  },
  {
    name: 'pypdfium2 and PDFium (Python, in the parser image)',
    license: '(Apache-2.0 OR BSD-3-Clause)',
    path: 'the parser image (Dockerfile), the CAD venv',
    licenseFile: 'scripts/license-texts/Apache-2.0.txt',
  }, // The Project converter (the Dockerfile's mpxj-build stage): one native
  // program, a separate executable the parser runs, never linked into
  // Mantle's code. Built from these jars as they are, and the samples it is
  // traced and checked on are MPXJ's own test data.
  {
    name: 'MPXJ 16.11.0 (Java, the Project converter mpp-to-mspdi in the parser image; source https://github.com/joniles/mpxj), and its test plans in server/parser/mpp/samples',
    license: 'LGPL-2.1-or-later',
    path: 'the parser image (Dockerfile, mpxj-build), /usr/local/bin/mpp-to-mspdi; server/parser/mpp/samples',
    licenseFile: 'scripts/license-texts/LGPL-2.1-or-later.txt',
  },
  {
    name: 'Apache POI 5.5.1, Apache Commons Codec 1.20.0, Collections 4.5.0, IO 2.21.0, Math 3.6.1, Apache Log4j API 2.24.3, SparseBitSet 1.3, RTF Parser Kit 1.16.0 (Java, in the Project converter)',
    license: 'Apache-2.0',
    path: 'the parser image (Dockerfile, mpxj-build), /usr/local/bin/mpp-to-mspdi',
    licenseFile: 'scripts/license-texts/Apache-2.0.txt',
  },
  {
    name: 'Jakarta XML Binding API 3.0.1, Eclipse Implementation of JAXB 3.0.2 (jaxb-runtime, jaxb-core, txw2), istack commons runtime 4.0.1, Jakarta Activation 2.0.1 (Java, in the Project converter)',
    license: 'BSD-3-Clause (Eclipse Distribution License 1.0)',
    path: 'the parser image (Dockerfile, mpxj-build), /usr/local/bin/mpp-to-mspdi',
    licenseFile: 'scripts/license-texts/BSD-3-Clause.txt',
  },
  {
    name: 'GraalVM Community Edition 25.0.2 native image runtime and the OpenJDK 25 class library compiled into the Project converter',
    license: 'GPL-2.0-only WITH Classpath-exception-2.0',
    path: 'the parser image (Dockerfile, mpxj-build), /usr/local/bin/mpp-to-mspdi',
    licenseFile: 'scripts/license-texts/GPL-2.0-with-Classpath-exception.txt',
  },
];

const LICENSE_FILE_RE = /^(LICEN[SC]E|COPYING|NOTICE|UNLICENSE)(\..*)?$/i;

// Canonical SPDX license texts bundled under scripts/license-texts/, used as a
// fallback when a package ships no license file of its own. Important for
// notice-required / copyleft licenses (e.g. LGPL) where the full text must travel
// with the distribution. Some SPDX ids alias onto a single bundled body.
const canonicalTextDir = join(repoRoot, 'scripts', 'license-texts');
const CANONICAL_ALIASES = {
  'lgpl-3.0': 'LGPL-3.0-or-later',
  'lgpl-3.0-only': 'LGPL-3.0-or-later',
  'lgpl-3.0-or-later': 'LGPL-3.0-or-later',
};
const canonicalCache = new Map();

function readCanonicalFile(id) {
  if (canonicalCache.has(id)) return canonicalCache.get(id);
  let text = null;
  try {
    text = readFileSync(join(canonicalTextDir, `${id}.txt`), 'utf8').trim() || null;
  } catch {
    // no canonical text on disk for this licence id — leave null
  }
  canonicalCache.set(id, text);
  return text;
}

/** Resolve a (possibly composite, e.g. "MIT AND ISC") SPDX id to bundled canonical
 *  text. For AND-expressions, concatenate every part we have; for OR, take the first. */
function canonicalLicenseText(licenseId) {
  const raw = String(licenseId)
    .replace(/^\(|\)$/g, '')
    .trim();
  const isAnd = /\bAND\b/i.test(raw);
  const parts = raw.split(/\s+(?:AND|OR)\s+/i).map((p) => p.trim());
  const resolved = parts
    .map((p) => CANONICAL_ALIASES[p.toLowerCase()] || p)
    .map((id) => ({ id, text: readCanonicalFile(id) }))
    .filter((r) => r.text);
  if (!resolved.length) return null;
  if (isAnd && resolved.length > 1) {
    return {
      label: resolved.map((r) => r.id).join(' AND '),
      text: resolved.map((r) => `=== ${r.id} ===\n\n${r.text}`).join('\n\n'),
    };
  }
  return { label: resolved[0].id, text: resolved[0].text };
}

/** Best-effort read of the verbatim license text from a package's install dir. */
function readLicenseText(pkgPath) {
  if (!pkgPath) return null;
  let entries;
  try {
    entries = readdirSync(pkgPath);
  } catch {
    return null;
  }
  // Prefer an actual LICENSE/COPYING file; fall back to none.
  const candidates = entries
    .filter((f) => LICENSE_FILE_RE.test(f))
    .sort((a, b) => {
      // Plain "LICENSE" before "LICENSE-MIT" before "NOTICE", etc.
      const score = (n) => (/^licen[sc]e(\.|$)/i.test(n) ? 0 : /^copying/i.test(n) ? 1 : 2);
      return score(a) - score(b) || a.length - b.length;
    });
  for (const file of candidates) {
    const full = join(pkgPath, file);
    try {
      if (!statSync(full).isFile()) continue;
      const text = readFileSync(full, 'utf8').trim();
      if (text) return { file, text };
    } catch {
      /* keep trying */
    }
  }
  return null;
}

/** Escape a value for safe use inside a Markdown table cell. */
function td(s) {
  return String(s ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\n+/g, ' ')
    .trim();
}

function authorName(author) {
  if (!author) return '';
  // npm's short form is `name <email> (url)`: the notice names the author only.
  if (typeof author === 'string') return author.replace(/\s*[<(].*$/, '').trim();
  if (typeof author === 'object') return author.name || '';
  return '';
}

/** A web address. Without a `homepage` bun gives the `repository` as written. */
function homepageUrl(homepage) {
  if (!homepage) return '';
  const url = /^[\w.-]+\/[\w.-]+$/.test(homepage) ? `https://github.com/${homepage}` : homepage;
  return url
    .replace(/^git\+/, '')
    .replace(/^git:\/\//, 'https://')
    .replace(/^(git@github\.com:|github:)/, 'https://github.com/')
    .replace(/\.git$/, '');
}

function main() {
  const grouped = collectLicenses();
  const licenseIds = Object.keys(grouped).sort((a, b) =>
    a.toLowerCase().localeCompare(b.toLowerCase()),
  );

  // Flatten to a sorted, de-duplicated package list while remembering the license id.
  const packages = [];
  let total = 0;
  for (const licenseId of licenseIds) {
    for (const pkg of grouped[licenseId]) {
      packages.push({ ...pkg, licenseId });
      total += 1;
    }
  }

  const now = new Date().toISOString().slice(0, 10);
  const scope = includeDev ? 'all (production + development)' : 'production';

  const out = [];
  out.push('# Third-Party Notices');
  out.push('');
  out.push(
    'Mantle is distributed by **Cross Works Engineering (Pty) Ltd** under a dual license — ' +
      'the Functional Source License 1.1 (MIT future) for public use ([`LICENSE.md`](./LICENSE.md)) ' +
      'and a separate Commercial License for embedded/competing use ([`LICENSE-COMMERCIAL.md`](./LICENSE-COMMERCIAL.md)). ' +
      'See [`LICENSING.md`](./LICENSING.md) for the plain-language explainer.',
  );
  out.push('');
  out.push(
    'The Mantle product incorporates the third-party open-source software listed below. ' +
      'Each component remains under its own license; those licenses are reproduced verbatim ' +
      'here to satisfy their attribution and notice requirements. Nothing in Mantle’s own ' +
      'license alters the terms that apply to these components.',
  );
  out.push('');
  out.push(
    `> Generated by \`scripts/generate-notices.mjs\` on ${now} — scope: ${scope} dependencies. ` +
      'Do not edit by hand; re-run `bun run licenses:notices` after changing dependencies.',
  );
  out.push('');

  // ---- Summary table -------------------------------------------------------
  out.push('## Summary');
  out.push('');
  out.push(
    `A total of **${total}** ${scope} packages across **${licenseIds.length}** license types.`,
  );
  out.push('');
  out.push('| License | Packages |');
  out.push('| --- | ---: |');
  for (const id of licenseIds) {
    out.push(`| ${td(id)} | ${grouped[id].length} |`);
  }
  out.push('');
  out.push(
    '> **Note on copyleft components.** A small number of dependencies are licensed under the ' +
      'LGPL (e.g. `libheif-js`, `@img/sharp-libvips-*`). Mantle uses these as separate, ' +
      'dynamically-loaded libraries (WebAssembly / prebuilt native binaries) without modification; ' +
      'their LGPL terms are satisfied by this notice and by shipping them as replaceable, ' +
      'independently-licensed modules. Dual-licensed components (e.g. `jszip` MIT-or-GPL, ' +
      '`@zone-eu/mailsplit` MIT-or-EUPL) are used under their permissive (MIT) option. ' +
      'MPXJ (LGPL-2.1-or-later) is built, unmodified, into a separate program, `mpp-to-mspdi` ' +
      'in the parser image, which the parser runs as a child process and talks to by files ' +
      'only; its source and our build of it (`server/parser/mpp`, the Dockerfile) are public. ' +
      'The OpenJDK class library compiled into that program is GPL-2.0 with the Classpath ' +
      'Exception (see Bundled assets).',
  );
  out.push('');

  // ---- Per-package detail --------------------------------------------------
  out.push('## Components');
  out.push('');

  // Stable, human-friendly ordering: by license id, then package name.
  packages.sort(
    (a, b) =>
      a.licenseId.toLowerCase().localeCompare(b.licenseId.toLowerCase()) ||
      a.name.localeCompare(b.name),
  );

  let currentLicense = null;
  let missingText = 0;
  for (const pkg of packages) {
    if (pkg.licenseId !== currentLicense) {
      currentLicense = pkg.licenseId;
      out.push(`### ${currentLicense}`);
      out.push('');
    }
    const versions = Array.isArray(pkg.versions) ? pkg.versions.join(', ') : '';
    const author = authorName(pkg.author);
    const home = pkg.homepage ? ` — <${homepageUrl(pkg.homepage)}>` : '';
    out.push(`#### ${pkg.name}${versions ? ` (${versions})` : ''}`);
    out.push('');
    const meta = [];
    if (author) meta.push(`**Author:** ${author}`);
    meta.push(`**License:** ${pkg.licenseId}`);
    if (pkg.homepage) meta.push(`**Homepage:** ${homepageUrl(pkg.homepage)}`);
    out.push(meta.join(' · '));
    out.push('');

    const fence = (body) =>
      // Use a 4-backtick fence and break up any 3+ backtick run inside the body so a
      // license that itself contains a code fence can't escape the block.
      ['````', body.replace(/`{3,}/g, (m) => m.split('').join('​')), '````'];

    const lic = readLicenseText(pkg.paths && pkg.paths[0]);
    if (lic) {
      out.push(
        '<details><summary>License text</summary>',
        '',
        ...fence(lic.text),
        '',
        '</details>',
      );
    } else {
      const canonical = canonicalLicenseText(pkg.licenseId);
      if (canonical) {
        out.push(
          `<details><summary>License text — standard ${canonical.label} text (no per-package file bundled)</summary>`,
          '',
          ...fence(canonical.text),
          '',
          '</details>',
        );
      } else {
        missingText += 1;
        out.push(
          `_No bundled license file found in the package; refer to the \`${pkg.licenseId}\` ` +
            `standard license text${home ? ' and the project homepage' : ''}._${home}`,
        );
      }
    }
    out.push('');
  }

  // Files the repo ships itself, not through a package (a font the PNG
  // renderer bundles). Each keeps its licence file beside it.
  if (BUNDLED_ASSETS.length) {
    out.push('## Bundled assets');
    out.push('');
    for (const a of BUNDLED_ASSETS) {
      out.push(`#### ${a.name}`);
      out.push('');
      out.push(`- License: ${a.license}`);
      out.push(`- Shipped as: \`${a.path}\``);
      out.push('');
      out.push('```');
      out.push(readFileSync(join(repoRoot, a.licenseFile), 'utf8').trim());
      out.push('```');
      out.push('');
    }
  }

  out.push('---');
  out.push('');
  const remainder =
    missingText > 0
      ? ` For ${missingText} component(s) no license file was bundled and no canonical text is on ` +
        'file; the SPDX identifier shown above governs.'
      : '';
  out.push(
    `_${total} components attributed; license text embedded for ${total - missingText} ` +
      "(each package's own file where present, otherwise the standard SPDX text)." +
      `${remainder}_`,
  );
  out.push('');

  writeFileSync(outPath, out.join('\n'), 'utf8');
  process.stderr.write(
    `Wrote ${outPath} — ${total} ${scope} components, ${licenseIds.length} license types ` +
      `(${total - missingText} with embedded text).\n`,
  );
}

main();
