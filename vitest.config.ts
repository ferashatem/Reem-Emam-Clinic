import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', include: ['tests/unit/**/*.test.ts'], environment: 'node' } },
      {
        test: {
          name: 'emulator',
          include: ['tests/emulator/**/*.test.ts'],
          environment: 'node',
          // Gives every worker a database of its own, so files run side by side.
          setupFiles: ['tests/emulator/setup.ts'],
          maxWorkers: 4,
          testTimeout: 20_000,
          hookTimeout: 30_000,
          env: { VITE_USE_EMULATOR: '1' },
        },
      },
    ],
  },
})
