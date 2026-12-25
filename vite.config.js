import { defineConfig, loadEnv } from 'vite';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const isGitHubPages = env.VITE_GITHUB_PAGES === 'true';
  return {
    plugins: [react()],
    base: isGitHubPages ? '/QuickCart/' : (env.VITE_BASE_PATH || '/'),
    server: { allowedHosts: ['.e2b.app'] },
    define: {
      'import.meta.env.VITE_API_URL': JSON.stringify(env.VITE_API_URL || env.API_URL || '')
    },
    build: {
      outDir: 'dist',
      rollupOptions: {
        input: {
          app: resolve(process.cwd(), 'index.html'),
          'static-page-localization': resolve(process.cwd(), 'src/static-page-localization.js')
        },
        output: {
          entryFileNames: chunk => chunk.name === 'static-page-localization' ? 'assets/static-page-localization.js' : 'assets/[name]-[hash].js',
          manualChunks(id) {
            if (id.includes('/node_modules/lucide-react/')) return 'lucide-icons';
          }
        }
      }
    }
  };
});
