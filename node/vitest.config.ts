import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Every test gets a clean env: tools read process.env at call time.
    unstubEnvs: true,
    restoreMocks: true,
  },
});
