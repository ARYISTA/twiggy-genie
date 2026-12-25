import { defineConfig } from "vitest/config";

const project = (name: string) => ({
  test: { name, include: [`tests/${name}/**/*.test.ts`], hookTimeout: 60_000, testTimeout: 30_000 },
});

export default defineConfig({
  test: { projects: ["unit", "integration", "security", "compatibility", "browser"].map(project) },
});
