import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

function buildVersion(): string {
  const date = new Date().toISOString().slice(0, 10).replaceAll('-', '.');
  const envHash = process.env.CF_PAGES_COMMIT_SHA?.slice(0, 7);
  let hash = envHash || '';
  if (!hash) {
    try {
      hash = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
    } catch {
      hash = 'dev';
    }
  }
  return `Version ${date} ${hash}`;
}

export default defineConfig({
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(buildVersion()),
  },
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('index.html', import.meta.url)),
        join: fileURLToPath(new URL('join/index.html', import.meta.url)),
      },
    },
  },
});
