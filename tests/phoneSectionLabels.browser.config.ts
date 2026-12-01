import { execFileSync } from "node:child_process";
import { defineConfig } from "vitest/config";
import { playwright } from "@vitest/browser-playwright";

// Run separately from Node unit tests: npx vitest run --config tests/phoneSectionLabels.browser.config.ts
// Ephemeral loopback-only TLS: the real remote app intentionally rejects HTTP.
const pem = execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes",
  "-subj", "/CN=localhost", "-days", "1", "-keyout", "-", "-out", "-"],
{ encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const https = { key: pem, cert: pem };
export default defineConfig({
  optimizeDeps: { include: ["react/jsx-dev-runtime"] },
  server: { https },
  test: {
    include: ["tests/phoneSectionLabels.browser.test.tsx"],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright({ launchOptions: {
        ...(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {}),
      } }),
      instances: [{ browser: "chromium" }],
    },
  },
});
