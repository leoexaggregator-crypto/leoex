import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
import swc from 'unplugin-swc';

export default defineConfig({
  plugins: [
    // Vitest transpiles with esbuild by default, and esbuild does not emit
    // `design:paramtypes`. NestJS constructor injection reads exactly that
    // metadata, so without SWC here the tests run against a transform the
    // production build does not use — and a dependency-injection failure passes
    // CI and 500s on the first request. SWC emits the metadata, matching tsc.
    swc.vite({
      module: { type: 'es6' },
      jsc: {
        target: 'es2022',
        parser: { syntax: 'typescript', decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
      },
    }),
  ],
  resolve: {
    // Tests resolve the workspace packages to their TypeScript source rather
    // than to dist, so `npm test` never depends on a prior build.
    alias: {
      '@avc/money': fileURLToPath(new URL('./packages/money/src/index.ts', import.meta.url)),
      '@avc/shared-types': fileURLToPath(new URL('./packages/shared-types/src/index.ts', import.meta.url)),
    },
  },
  test: {
    include: ['packages/**/*.test.ts', 'apps/**/*.test.ts'],
    environment: 'node',
    passWithNoTests: false,
  },
});
