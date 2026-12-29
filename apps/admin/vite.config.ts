import { defineConfig } from 'vite';

const target = process.env.SOLARI_DEV_SERVER ?? 'http://localhost:8080';

export default defineConfig({
  root: import.meta.dirname,
  base: '/admin/',
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  build: { target: 'es2024', outDir: '../server/dist/web/admin', emptyOutDir: true, assetsInlineLimit: 0 },
  server: { port: 5174, strictPort: true, proxy: { '/api': target, '/ws': { target, ws: true } } },
});
