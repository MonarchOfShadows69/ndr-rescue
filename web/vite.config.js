import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** Puts a .br and .gz copy next to every built file. The server sends those, so nothing is compressed per request. */
const compress = {
  name: 'compress',
  apply: 'build',
  closeBundle() {
    const dist = join(import.meta.dirname, 'dist');
    for (const file of readdirSync(dist, { recursive: true }).filter((f) => /\.(js|css|html)$/.test(f))) {
      const content = readFileSync(join(dist, file));
      writeFileSync(join(dist, `${file}.br`), brotliCompressSync(content));
      writeFileSync(join(dist, `${file}.gz`), gzipSync(content));
    }
  },
};

export default defineConfig({
  plugins: [react(), compress],
  server: { proxy: { '/api': 'http://localhost:8080' } },
});
