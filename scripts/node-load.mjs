/**
 * `bun run test:node`: every module of the contract packages loads on Node.
 *
 * The tests run on Bun. These packages are the ones mantle-client's tools (its
 * build and its tests) load on Node, so a module that uses something only Bun
 * has would pass here and break there. Each exported module is bundled, as a
 * client's build does with these packages (they ship TypeScript), and imported
 * on Node. packages/config is here because the others read it.
 */
import { globSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PACKAGES = [
  'client-types',
  'content-core',
  'voice-client',
  'share-ui',
  'app-build',
  'config',
];

if (process.versions.bun) throw new Error('node-load runs on Node: that is what it checks.');

const root = fileURLToPath(new URL('..', import.meta.url));
const esbuild = createRequire(join(root, 'packages/app-build/package.json'))('esbuild');
let failed = 0;

for (const name of PACKAGES) {
  const dir = join(root, 'packages', name);
  const { exports } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const entries = Object.values(exports)
    .flatMap((target) => globSync(target.replace('./', ''), { cwd: dir }))
    .filter((file) => /\.tsx?$/.test(file) && !/\.(test|fixture|d)\.tsx?$/.test(file));
  // Inside the package, so what stays external (esbuild) resolves from it.
  const outdir = join(dir, 'node_modules', '.node-load');
  mkdirSync(outdir, { recursive: true });
  try {
    await esbuild.build({
      absWorkingDir: dir,
      entryPoints: [...new Set(entries)],
      outdir,
      outExtension: { '.js': '.mjs' },
      bundle: true,
      splitting: true,
      format: 'esm',
      platform: 'node',
      target: `node${process.versions.node.split('.')[0]}`,
      jsx: 'automatic',
      external: ['esbuild'],
      loader: { '.css': 'empty', '.woff2': 'empty' },
      banner: {
        js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
      },
      logLevel: 'error',
    });
    const files = globSync('**/*.mjs', { cwd: outdir }).filter((f) => !/^chunk-/.test(f));
    for (const file of files) {
      try {
        await import(pathToFileURL(join(outdir, file)).href);
      } catch (err) {
        failed++;
        console.error(`✘ packages/${name}: ${relative('.', file)} does not load on Node`, err);
      }
    }
    if (files.length === 0) throw new Error(`packages/${name} exports no module`);
    console.log(`packages/${name}: ${files.length} modules load on Node ${process.versions.node}`);
  } finally {
    rmSync(outdir, { recursive: true, force: true });
  }
}
process.exit(failed ? 1 : 0);
