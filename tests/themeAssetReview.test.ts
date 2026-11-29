import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import sample from "./fixtures/theme-packages/midnight-maze.json";
import { MAX_DESCRIPTOR_LICENSE_TEXT_BYTES, MAX_THEME_DESCRIPTOR_BYTES } from "../src/lib/themeAssetDescriptor";
import { validateThemePackage } from "../src/lib/themePackage";
import { MAX_REVIEW_ASSETS, parseThemeAssetReview, themeReviewFailure } from "../src/lib/themeAssetReview";

const pkg = validateThemePackage(sample)!;
const view = {
  reviewId: "a".repeat(32),
  package: pkg,
  reference: { id: pkg.id, version: pkg.version, digest: "b".repeat(64) },
  validatorVersion: "theme-assets-1",
  descriptorDigest: "c".repeat(64),
  descriptorBytes: 2048,
  assetCount: 2,
  licenseText: "MIT License\n\nPermission is hereby granted.",
};
const clone = () => JSON.parse(JSON.stringify(view));
const invalid = (mutate: (value: any) => void) => {
  const value = clone();
  mutate(value);
  return parseThemeAssetReview(value);
};

describe("theme asset review view", () => {
  it("parses bounded review metadata and keeps the exact reference", () => {
    expect(parseThemeAssetReview(view)).toEqual(view);
    expect(parseThemeAssetReview(clone())).toEqual(view);
    expect(readFileSync(new URL("./fixtures/theme-packages/midnight-maze.json", import.meta.url), "utf8")).toContain("midnight-maze");
  });

  it("rejects unknown metadata keys at every level", () => {
    for (const mutate of [
      (value: any) => { value.path = "/tmp/theme.zip"; },
      (value: any) => { value.descriptor = "{}"; },
      (value: any) => { value.package.extra = true; },
      (value: any) => { value.package.appearance.css = "body{}"; },
      (value: any) => { value.reference.assetBytes = "AAAA"; },
    ]) expect(invalid(mutate)).toBeNull();
  });

  it("rejects ids, versions, digests and identity mismatches", () => {
    for (const mutate of [
      (value: any) => { value.reviewId = value.reviewId.toUpperCase(); },
      (value: any) => { value.reviewId = value.reviewId.slice(1); },
      (value: any) => { value.validatorVersion = "theme-assets-2"; },
      (value: any) => { value.descriptorDigest = "C".repeat(64); },
      (value: any) => { value.reference.digest = "b".repeat(63); },
      (value: any) => { value.reference.version = "9.9.9"; },
      (value: any) => { value.package.version = "9.9.9"; },
      (value: any) => { value.reference.id = "other-theme"; },
    ]) expect(invalid(mutate)).toBeNull();
  });

  it("enforces descriptor, asset and license budgets", () => {
    expect(invalid(value => { value.descriptorBytes = 0; })).toBeNull();
    expect(invalid(value => { value.descriptorBytes = -1; })).toBeNull();
    expect(invalid(value => { value.descriptorBytes = 1.5; })).toBeNull();
    expect(invalid(value => { value.descriptorBytes = MAX_THEME_DESCRIPTOR_BYTES + 1; })).toBeNull();
    expect(invalid(value => { value.assetCount = -1; })).toBeNull();
    expect(invalid(value => { value.assetCount = MAX_REVIEW_ASSETS + 1; })).toBeNull();
    expect(invalid(value => { value.assetCount = 1.5; })).toBeNull();
    expect(invalid(value => { value.licenseText = ""; })).toBeNull();
    expect(invalid(value => { value.licenseText = "\uFEFFMIT"; })).toBeNull();
    expect(invalid(value => { value.licenseText = "MIT\0"; })).toBeNull();
    expect(invalid(value => { value.licenseText = "\ud800"; })).toBeNull();
    expect(invalid(value => { value.licenseText = "a".repeat(MAX_DESCRIPTOR_LICENSE_TEXT_BYTES + 1); })).toBeNull();

    expect(invalid(value => { value.descriptorBytes = MAX_THEME_DESCRIPTOR_BYTES; })).not.toBeNull();
    expect(invalid(value => { value.assetCount = MAX_REVIEW_ASSETS; })).not.toBeNull();
    expect(invalid(value => { value.licenseText = "a".repeat(MAX_DESCRIPTOR_LICENSE_TEXT_BYTES); })).not.toBeNull();
  });

  it("rejects non-object and malformed replies", () => {
    for (const bad of [null, "review", [], {}, { ...view, extra: true }, { ...view, package: null }]) {
      expect(parseThemeAssetReview(bad)).toBeNull();
    }
  });
});

describe("theme asset review failures", () => {
  it("maps only known native codes to fixed text without echoing the thrown message", () => {
    const expired = themeReviewFailure({ code: "expired", message: "/Users/someone/theme.zip" });
    expect(expired).toEqual({
      code: "expired",
      message: "This theme review has expired. Start a new review.",
      newReview: true, retry: false, uncertain: false,
    });
    expect(JSON.stringify(expired)).not.toContain("Users");

    expect(themeReviewFailure({ code: "busy" })).toMatchObject({ code: "busy", retry: true, uncertain: false });
    expect(themeReviewFailure({ code: "stale" })).toMatchObject({ code: "stale", newReview: true, retry: false });
    expect(themeReviewFailure({ code: "invalid" })).toMatchObject({ code: "invalid", newReview: false, retry: false, uncertain: false });
    expect(themeReviewFailure({ code: "failed" })).toMatchObject({ code: "failed", retry: false, uncertain: true });
  });

  it("treats unknown or hostile errors as an uncertain install result", () => {
    for (const bad of [null, "expired", { code: 42 }, { code: "Expired" }, { message: "/secret/path" }, new Error("raw")]) {
      const failure = themeReviewFailure(bad);
      expect(failure.code).toBe("unknown");
      expect(failure.uncertain).toBe(true);
      expect(failure.retry).toBe(false);
      expect(failure.message).not.toContain("secret");
    }
  });

  it("uses cancel-specific static text", () => {
    expect(themeReviewFailure({ code: "busy" }, "cancel").message).toContain("Cancel");
    expect(themeReviewFailure({ code: "expired" }, "cancel").message).toBe("This theme review has expired.");
    expect(themeReviewFailure(new Error("/secret/path"), "cancel").message).not.toContain("secret");
  });
});
