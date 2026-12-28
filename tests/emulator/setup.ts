const run = process.env.TEST_RUN ?? 'main'
process.env.VITE_EMULATOR_PROJECT = `demo-${run}-${process.env.VITEST_POOL_ID ?? '1'}`
