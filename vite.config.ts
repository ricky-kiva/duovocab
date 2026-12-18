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

function stripSetImmediateEvalFallback(): Plugin {
  const throwExpr =
    '(function(){throw new TypeError("setImmediate requires a function argument")})()';
  const yodaExprPattern =
    /((['"])function\2\s*!==?\s*typeof\s+([A-Za-z_$][\w$]*)\s*&&\s*\(\s*\3\s*=\s*)(?:new\s+)?Function\(\s*(['"])\4\s*\+\s*\3\s*\)(\s*\))/g;
  const standardExprPattern =
    /(typeof\s+([A-Za-z_$][\w$]*)\s*!==?\s*(['"])function\3\s*&&\s*\(\s*\2\s*=\s*)(?:new\s+)?Function\(\s*(['"])\4\s*\+\s*\2\s*\)(\s*\))/g;
  const ifBlockPattern =
    /(if\s*\(\s*(?:typeof\s+([A-Za-z_$][\w$]*)\s*!==?\s*(['"])function\3|(['"])function\4\s*!==?\s*typeof\s+([A-Za-z_$][\w$]*))\s*\)\s*\{?\s*(?:\2|\5)\s*=\s*)(?:new\s+)?Function\(\s*(['"])\6\s*\+\s*(?:\2|\5)\s*\)/g;

  return {
    name: 'strip-setimmediate-eval-fallback',
    enforce: 'post',
    renderChunk(code, chunk) {
      if (!chunk.fileName.endsWith('.js')) {
        return null;
      }
      if (chunk.name !== 'popup' && !chunk.fileName.includes('popup')) {
        return null;
      }
      const nextCode = code
        .replace(yodaExprPattern, `$1${throwExpr}$5`)
        .replace(standardExprPattern, `$1${throwExpr}$5`)
        .replace(ifBlockPattern, `$1${throwExpr}`);
      if (nextCode === code) {
        return null;
      }
      return { code: nextCode, map: null };
    },
  };
}

export default defineConfig({
  root: resolve(rootDir, 'src/ui'),
  base: './',
  plugins: [stripSetImmediateEvalFallback(), copyExtensionAssets()],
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
