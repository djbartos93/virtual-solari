import { build } from 'esbuild';

// One file with everything in it, so the container image needs neither npm nor node_modules.
await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/main.mjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  legalComments: 'external',
  // Dependencies written as CommonJS call require at run time.
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url); const __filename = import.meta.filename; const __dirname = import.meta.dirname;",
  },
  absWorkingDir: import.meta.dirname,
  logLevel: 'warning',
});
