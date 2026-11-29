import { describe, expect, it } from "vitest";
import sample from "./fixtures/theme-packages/midnight-maze.json";
import { VALIDATOR_VERSION } from "../src/lib/themeAssetDescriptor";
import { remoteThemeCatalogSignature } from "../src/lib/useRemoteThemeCatalog";
import { validateThemePackage } from "../src/lib/themePackage";
import type { CustomThemeReference, ThemePackage } from "../src/lib/themePackage";
import type { InstalledTheme } from "../src/lib/nativeTheme";
import type { PreparedThemeHint } from "../src/lib/themeResourceHint";

const base = validateThemePackage(sample)!;
const pkg = (overrides: Partial<ThemePackage> = {}): ThemePackage =>
  validateThemePackage({ ...base, ...overrides })!;
const reference = (digest = "a".repeat(64)): CustomThemeReference =>
  ({ id: base.id, version: base.version, digest });

function legacy(overrides: Partial<InstalledTheme> = {}): InstalledTheme {
  const packageValue = overrides.package ?? pkg();
  return {
    package: packageValue,
    reference: reference(),
    source: JSON.stringify(packageValue),
    ...overrides,
  };
}

function hint(overrides: Partial<PreparedThemeHint> = {}): PreparedThemeHint {
  return {
    reference: reference(),
    descriptorHint: {
      validatorVersion: VALIDATOR_VERSION,
      descriptorDigest: "b".repeat(64),
      descriptorBytes: 1024,
    },
    ...overrides,
  };
}

describe("remote theme catalog signature", () => {
  it("ignores new arrays and objects from repeated snapshots", () => {
    const first = remoteThemeCatalogSignature([legacy()], [hint()]);
    const second = remoteThemeCatalogSignature([legacy()], [hint()]);
    expect(second).toBe(first);
  });

  it("includes the parsed legacy source and normalized package", () => {
    const first = remoteThemeCatalogSignature([legacy()], []);
    expect(remoteThemeCatalogSignature([{ ...legacy(), source: JSON.stringify(pkg(), null, 2) }], []))
      .not.toBe(first);
    expect(remoteThemeCatalogSignature([legacy({ package: pkg({ name: "Other Name" }) })], []))
      .not.toBe(first);
  });

  it("changes with any descriptor hint field", () => {
    const first = remoteThemeCatalogSignature([], [hint()]);
    for (const changed of [
      hint({ reference: reference("c".repeat(64)) }),
      hint({ descriptorHint: { ...hint().descriptorHint, descriptorDigest: "d".repeat(64) } }),
      hint({ descriptorHint: { ...hint().descriptorHint, descriptorBytes: 1025 } }),
    ]) {
      expect(remoteThemeCatalogSignature([], [changed])).not.toBe(first);
    }
  });

  it("keeps legacy and hinted rows distinct", () => {
    expect(remoteThemeCatalogSignature([legacy()], []))
      .not.toBe(remoteThemeCatalogSignature([], [hint()]));
  });
});
