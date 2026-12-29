import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
    },
  },
  test: {
    environment: "jsdom",
    include: ["lib/**/*.test.ts", "tests/**/*.test.ts", "tests/**/*.test.tsx"],
    globals: false,
    // 既定の5秒は、ほかの重い処理と並ぶ PC で届かないことがある。止まった試験を見つけるための上限で、速さの基準ではない
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
