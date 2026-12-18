import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const rootDir = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  build: {
    outDir: resolve(rootDir, 'dist'),
    emptyOutDir: false,
    lib: {
      entry: resolve(rootDir, 'src/content/duolingo.content.ts'),
      name: 'DuovocabContent',
      formats: ['iife'],
      fileName: () => 'content.js',
    },
  },
});
