import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Built straight into the nginx document root.
  build: {
    outDir: '../../public', emptyOutDir: false, sourcemap: false,
    rollupOptions: {
      output: {
        // React and the router change far less often than our pages, so they
        // get their own long-cached file: a deploy re-downloads only our code.
        manualChunks: { react: ['react', 'react-dom', 'react-router-dom'] },
      },
    },
  },
  server: {
    port: 5173,
    proxy: { '/v1': 'http://127.0.0.1:3000', '/hooks': 'http://127.0.0.1:3000' },
  },
});
