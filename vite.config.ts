import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Paths served by the gateway. Log in at the gateway's own port once: cookies
// ignore ports, so the session also works on the dev server.
const gateway = process.env.HOMEJUKE_GATEWAY ?? 'http://localhost:8085';
const gatewayPaths = ['/api', '/albumart', '/playlistart', '/assets', '/nct-info', '/me', '/proxy', '/script', '/login', '/logout'];

export default defineConfig({
  base: '/app/',
  define: { __APP_VERSION__: JSON.stringify(process.env.npm_package_version ?? 'dev') },
  plugins: [react(), tailwindcss()],
  // Inlined assets would need a looser content security policy.
  build: { assetsInlineLimit: 0 },
  server: {
    proxy: {
      ...Object.fromEntries(gatewayPaths.map((path) => [path, { target: gateway }])),
      '/ws': { target: gateway, ws: true },
    },
  },
  test: { environment: 'jsdom', include: ['src/**/*.test.{ts,tsx}'] },
});
