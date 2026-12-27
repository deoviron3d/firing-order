import { defineConfig } from 'vitest/config';
export default defineConfig({
  base: './',
  build: { target: 'es2022', chunkSizeWarningLimit: 900, rolldownOptions: { input: ['index.html', 'fx.html'] } },
  test: { include: ['tests/**/*.test.ts'], testTimeout: 180000 },
});
