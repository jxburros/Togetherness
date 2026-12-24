import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const apiPort = process.env.TOGETHERNESS_PORT ?? '47317';

export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: '../dist/web', emptyOutDir: true },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: Object.fromEntries(['/api', '/open', '/play'].map((path) => [path, { target: `http://127.0.0.1:${apiPort}`, changeOrigin: false }])),
  },
});
