/**
 * The libraries an app imports are external: the bundler never opens their
 * files. Main's metafile backstop (inputsOutsideTheApp, index.ts) refuses a
 * build that read any file off the app, so a green build already says so;
 * this checks the metafile itself, from a spy on esbuild (it runs as it is).
 */
import esbuild from 'esbuild';
import { describe, expect, it, vi } from 'vitest';
import { APP_LIBRARY_SPECIFIERS, buildApp } from './index';
import { LIBRARY_EXPORTS_FIXTURE, RUNTIME_EXPORTS_FIXTURE } from './runtime-exports.fixture';

const build = vi.spyOn(esbuild, 'build');

/** The runtime shapes of the libraries (subsets), as app-libraries.test.ts. */
const RT: Record<string, string[]> = { ...RUNTIME_EXPORTS_FIXTURE, ...LIBRARY_EXPORTS_FIXTURE };

describe('library imports read no file', () => {
  for (const spec of APP_LIBRARY_SPECIFIERS) {
    it(`'${spec}': the metafile holds the app's own files only`, async () => {
      build.mockClear();
      const res = await buildApp(
        {
          entry: 'App.tsx',
          files: {
            'App.tsx': `import * as lib from '${spec}';\nconsole.log(lib);\nexport default function App() { return <div />; }\n`,
          },
        },
        { runtimeExports: RT },
      );
      expect(res.errors).toEqual([]);
      expect(build).toHaveBeenCalledTimes(1);
      const inputs = Object.keys((await build.mock.results[0]!.value).metafile?.inputs ?? {});
      expect(inputs).toContain('app:App.tsx');
      for (const input of inputs) {
        expect(input).not.toMatch(/node_modules|canvas-runtime|app-runtime|diagram-templates\//);
        expect(input === 'app:App.tsx' || input.endsWith('<stdin>'), input).toBe(true);
      }
    });
  }
});
