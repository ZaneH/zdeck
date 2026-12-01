import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("rebuilds the phone's static shell before starting the native dev server", () => {
  const config = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
  expect(config.build.frontendDist).toBe("../dist");
  expect(config.build.beforeDevCommand).toBe("npm run build && npm run dev");
});
