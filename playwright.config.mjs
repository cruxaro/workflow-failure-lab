import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./browser",
  timeout: 60_000,
  reporter: "list",
  workers: 1,
  use: { browserName: "chromium", locale: "en-US", reducedMotion: "reduce" },
  projects: [
    { name: "desktop", use: { viewport: { width: 1440, height: 1020 } } },
    { name: "narrow", use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
  ],
});
