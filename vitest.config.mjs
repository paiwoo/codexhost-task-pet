import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["tests/**/*.test.mjs"], testTimeout: 10_000, maxWorkers: 2 },
});
