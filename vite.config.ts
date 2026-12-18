import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const rootDir = fileURLToPath(new URL('.', import.meta.url));

function copyExtensionAssets(): Plugin {
  return {
    name: 'copy-extension-assets',
    closeBundle() {
      const distDir = resolve(rootDir, 'dist');
      const assetsDir = resolve(distDir, 'assets');
      const iconsDestDir = resolve(distDir, 'icons');

      mkdirSync(distDir, { recursive: true });
      mkdirSync(assetsDir, { recursive: true });
      mkdirSync(iconsDestDir, { recursive: true });

      copyFileSync(resolve(rootDir, 'manifest.json'), resolve(distDir, 'manifest.json'));

      const wasmSrc = resolve(rootDir, 'node_modules/sql.js/dist/sql-wasm.wasm');
      if (existsSync(wasmSrc)) {
        copyFileSync(wasmSrc, resolve(assetsDir, 'sql-wasm.wasm'));
      }

      const iconsSrcDir = resolve(rootDir, 'public/icons');
      if (existsSync(iconsSrcDir)) {
        for (const file of readdirSync(iconsSrcDir)) {
          copyFileSync(resolve(iconsSrcDir, file), resolve(iconsDestDir, file));
        }
      }
    },
  };
}

export default defineConfig({
  root: resolve(rootDir, 'src/ui'),
  base: './',
  plugins: [copyExtensionAssets()],
  build: {
    outDir: resolve(rootDir, 'dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        popup: resolve(rootDir, 'src/ui/popup.html'),
      },
    },
  },
});
