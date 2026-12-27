import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Paths served by the server. Log in at the server's own port once: cookies
// ignore ports, so the session also works on the dev server.
const server = process.env.HOMEJUKE_SERVER ?? 'http://localhost:8085';
const serverPaths = ['/api', '/albumart', '/playlistart', '/assets', '/download', '/upload', '/nct-info', '/youtube-info', '/me', '/proxy', '/script', '/login', '/logout'];

export default defineConfig({
  base: '/app/',
  define: { __APP_VERSION__: JSON.stringify(process.env.npm_package_version ?? 'dev') },
  plugins: [react(), tailwindcss()],
  // Inlined assets would need a looser content security policy.
  build: { assetsInlineLimit: 0 },
  server: {
    proxy: {
      ...Object.fromEntries(serverPaths.map((path) => [path, { target: server }])),
      '/ws': { target: server, ws: true },
    },
  },
  test: { environment: 'jsdom', include: ['src/**/*.test.{ts,tsx}'] },
});
