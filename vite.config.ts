import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const API = `http://localhost:${process.env.PORT || 4310}`;

export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: '../dist/web', emptyOutDir: true, chunkSizeWarningLimit: 900 },
  server: {
    port: 5310,
    strictPort: true,
    proxy: { '/api': { target: API, changeOrigin: false } },
  },
  test: { root: '.', include: ['tests/**/*.test.ts'], pool: 'forks' },
} as any);
