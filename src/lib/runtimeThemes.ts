import { readNativeThemeSource } from "./nativeTheme";
import { THEME_ERROR_KINDS } from "./nativeTheme";
import type { InstalledTheme, ThemeError } from "./nativeTheme";
import {
  createNativeThemeAssetLoader,
  loadNativeThemeDescriptor,
  parseThemeCatalogSummary,
} from "./nativeThemeResources";
import type { NativeThemeCatalogSummary, NativeThemeSummary } from "./nativeThemeResources";
import {
  RemoteThemeResourceError,
  createRemoteThemeAssetLoader,
  loadRemoteThemeDescriptor,
} from "./remoteThemeResources";
import type { ThemeAssetLoader } from "./themeAssetResources";
import { validateCustomThemeReference, validateThemePackage } from "./themePackage";
import type { CustomThemeReference, ThemePackage } from "./themePackage";
import { parseNativeThemeDescriptorHint } from "./themeResourceHint";
import type { NativeThemeDescriptorHint, PreparedThemeHint } from "./themeResourceHint";
import type { ValidatedThemeAssetDescriptor } from "./themeAssetDescriptor";

/** Matches the native catalog and wire appearance budget; larger inputs are invalid. */
export const MAX_RUNTIME_THEME_ROWS = 16;

/**
 * A prepared theme whose descriptor and loader were already proved by the native or remote
 * resource client. `package`/`reference` are the verified descriptor's own values.
 */
export interface PreparedRuntimeTheme {
  kind: "prepared";
  package: ThemePackage;
  reference: CustomThemeReference;
  descriptor: ValidatedThemeAssetDescriptor;
  load: ThemeAssetLoader;
}

/** Legacy installed themes keep their required `source`; prepared themes never fake one. */
export type RuntimeTheme = InstalledTheme | PreparedRuntimeTheme;

export function isPreparedRuntimeTheme(theme: RuntimeTheme): theme is PreparedRuntimeTheme {
  return "kind" in theme && theme.kind === "prepared";
}

export type RuntimeThemeAuthority = "native" | "remote";

/**
 * One catalog row, memory only and never serialized: no sources, CSS or asset bytes in a
 * summary. `authority` tags the cache arm so a row is never reused across transports.
 */
export interface RuntimeThemeRow {
  reference: CustomThemeReference;
  package: ThemePackage | null;
  status: "pending" | "ready" | "unavailable";
  theme: RuntimeTheme | null;
  error: string | null;
  descriptorHint?: NativeThemeDescriptorHint;
  authority: RuntimeThemeAuthority;
}

const UNUSABLE = "This theme has no usable native resources.";
const MISMATCH = "The theme resources do not match the installed theme.";
const SOURCE_ERROR = "This theme source could not be read.";
const RESOURCE_ERROR = "The theme resources could not be loaded.";
const INVALID = "The runtime theme catalog request was invalid.";

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const aborted = () => new DOMException("The operation was aborted.", "AbortError");
const active = (signal: AbortSignal) => { if (signal.aborted) throw aborted(); };
const isAbort = (value: unknown) => record(value) && value.name === "AbortError";
const invalid: () => never = () => { throw { kind: "invalid_arguments", message: INVALID } satisfies ThemeError; };
const mismatch = (): ThemeError => ({ kind: "protocol", message: MISMATCH });

const themeError = (value: unknown): value is ThemeError =>
  record(value) && typeof value.kind === "string" && typeof value.message === "string"
  && value.message.length > 0 && (THEME_ERROR_KINDS as readonly string[]).includes(value.kind);

/** Only typed trusted errors expose their message; anything else becomes a fixed text. */
const safeError = (error: unknown, fallback: string): string =>
  error instanceof RemoteThemeResourceError || themeError(error) ? error.message : fallback;

const sameReference = (a: CustomThemeReference, b: CustomThemeReference) =>
  a.id === b.id && a.version === b.version && a.digest === b.digest;
// Validated packages are canonical snapshots, so a serialized compare is stable.
const samePackage = (a: ThemePackage | null, b: ThemePackage) =>
  a !== null && JSON.stringify(a) === JSON.stringify(b);
const sameHint = (a?: NativeThemeDescriptorHint, b?: NativeThemeDescriptorHint) =>
  a !== undefined && b !== undefined && a.validatorVersion === b.validatorVersion
  && a.descriptorDigest === b.descriptorDigest && a.descriptorBytes === b.descriptorBytes;

function unavailableRow(
  reference: CustomThemeReference,
  pkg: ThemePackage | null,
  error: string,
  authority: RuntimeThemeAuthority,
): RuntimeThemeRow {
  return Object.freeze({ reference, package: pkg, status: "unavailable", theme: null, error, authority });
}

function pendingRow(
  reference: CustomThemeReference,
  pkg: ThemePackage | null,
  descriptorHint: NativeThemeDescriptorHint | undefined,
  authority: RuntimeThemeAuthority,
): RuntimeThemeRow {
  return Object.freeze({
    reference, package: pkg, status: "pending", theme: null, error: null,
    ...(descriptorHint ? { descriptorHint } : {}), authority,
  });
}

function readyRow(
  reference: CustomThemeReference,
  pkg: ThemePackage,
  theme: RuntimeTheme,
  descriptorHint: NativeThemeDescriptorHint | undefined,
  authority: RuntimeThemeAuthority,
): RuntimeThemeRow {
  return Object.freeze({
    reference, package: pkg, status: "ready", theme, error: null,
    ...(descriptorHint ? { descriptorHint } : {}), authority,
  });
}

const preparedTheme = (
  descriptor: ValidatedThemeAssetDescriptor,
  load: ThemeAssetLoader,
): PreparedRuntimeTheme => ({
  kind: "prepared",
  package: descriptor.package,
  reference: { ...descriptor.reference },
  descriptor,
  load,
});

/** Only a fully ready row of the same transport, reference and verified package is reusable. */
function cachedReady(
  previous: readonly RuntimeThemeRow[] | undefined,
  authority: RuntimeThemeAuthority,
  reference: CustomThemeReference,
): RuntimeThemeRow | undefined {
  return previous?.find((row) => row?.authority === authority && row.status === "ready"
    && row.theme !== null && sameReference(row.reference, reference));
}

interface LoadedRuntimeTheme {
  theme: RuntimeTheme;
  package: ThemePackage;
  descriptorHint?: NativeThemeDescriptorHint;
}

interface Plan {
  row: RuntimeThemeRow;
  fallback: string;
  load?: (signal: AbortSignal) => Promise<LoadedRuntimeTheme>;
}

function nativePlan(theme: NativeThemeSummary, previous: readonly RuntimeThemeRow[] | undefined): Plan {
  const reference = validateCustomThemeReference(theme.reference);
  if (!reference) invalid();
  const pkg = theme.package;
  if (theme.availability !== "ready") {
    // The bounded parser already sanitized this text.
    return { row: unavailableRow(reference, pkg, theme.error ?? UNUSABLE, "native"), fallback: SOURCE_ERROR };
  }
  if (theme.format === "json" || !theme.descriptorHint) {
    const cached = cachedReady(previous, "native", reference);
    if (cached && cached.theme && !isPreparedRuntimeTheme(cached.theme) && samePackage(cached.package, pkg)) {
      return { row: cached, fallback: SOURCE_ERROR };
    }
    return {
      row: pendingRow(reference, pkg, undefined, "native"),
      fallback: SOURCE_ERROR,
      load: async () => {
        const loaded = await readNativeThemeSource(reference);
        if (!sameReference(loaded.reference, reference) || !samePackage(loaded.package, pkg)) throw mismatch();
        return { theme: loaded, package: loaded.package };
      },
    };
  }
  const descriptorHint = theme.descriptorHint;
  const cached = cachedReady(previous, "native", reference);
  if (cached && cached.theme && isPreparedRuntimeTheme(cached.theme)
    && sameHint(cached.descriptorHint, descriptorHint) && samePackage(cached.package, pkg)) {
    return { row: cached, fallback: RESOURCE_ERROR };
  }
  return {
    row: pendingRow(reference, pkg, descriptorHint, "native"),
    fallback: RESOURCE_ERROR,
    load: async (signal) => {
      const descriptor = await loadNativeThemeDescriptor(theme, signal);
      const load = createNativeThemeAssetLoader(theme, descriptor);
      if (!sameReference(descriptor.reference, reference) || !samePackage(descriptor.package, pkg)) throw mismatch();
      return { theme: preparedTheme(descriptor, load), package: descriptor.package, descriptorHint };
    },
  };
}

function nativePlans(
  summary: NativeThemeCatalogSummary,
  previous: readonly RuntimeThemeRow[] | undefined,
): Plan[] {
  const pinned = parseThemeCatalogSummary(summary);
  if (!pinned) invalid();
  return pinned.themes.map((theme) => nativePlan(theme, previous));
}

/**
 * Legacy adapter `list()` fallback: one ready native row per listed installed theme. The source is
 * already carried by the adapter payload, so nothing is fetched or reconstructed here.
 */
export function installedThemeRows(themes: readonly InstalledTheme[]): RuntimeThemeRow[] {
  if (!Array.isArray(themes) || themes.length > MAX_RUNTIME_THEME_ROWS) invalid();
  const identities = new Set<string>();
  return themes.map((theme) => {
    const reference = validateCustomThemeReference(theme?.reference);
    const pkg = validateThemePackage(theme?.package);
    if (!reference || !pkg || pkg.id !== reference.id || pkg.version !== reference.version
      || typeof theme.source !== "string") invalid();
    const identity = `${reference.id}@${reference.version}`;
    if (identities.has(identity)) invalid();
    identities.add(identity);
    const owned: InstalledTheme = {
      package: pkg,
      reference,
      source: theme.source,
      ...(theme.style
        ? { style: { css: theme.style.css, presentation: structuredClone(theme.style.presentation) } }
        : {}),
    };
    return readyRow(reference, pkg, owned, undefined, "native");
  });
}

/** Immediate catalog rows: reusable ready rows plus pending placeholders, no resource fetch. */
export function pendingNativeThemeCatalog(
  summary: NativeThemeCatalogSummary,
  previousRows: readonly RuntimeThemeRow[] = [],
): RuntimeThemeRow[] {
  return nativePlans(summary, previousRows).map((plan) => plan.row);
}

/**
 * Hydrates a native catalog summary: legacy rows through the exact per-reference source reader
 * and prepared archives through the verified descriptor/hint clients. Per-row failures become
 * unavailable rows; abort rejects the whole call. Only ready rows are reused, so a failed row is
 * retried on the next snapshot. The caller must drop `previousRows` on session or authority
 * change; rows are memory-only and never serialized.
 */
export async function hydrateNativeThemeCatalog(
  summary: NativeThemeCatalogSummary,
  signal: AbortSignal,
  previousRows: readonly RuntimeThemeRow[] = [],
): Promise<RuntimeThemeRow[]> {
  const plans = nativePlans(summary, previousRows);
  return settle(plans, signal, "native");
}

function remoteLegacyPlan(
  theme: InstalledTheme,
  reference: CustomThemeReference,
  previous: readonly RuntimeThemeRow[] | undefined,
): Plan {
  const pkg = validateThemePackage(theme?.package);
  if (!pkg || pkg.id !== reference.id || pkg.version !== reference.version
    || typeof theme.source !== "string") invalid();
  // The wire parser already decoded this source; package and reference are checked here again.
  const cached = cachedReady(previous, "remote", reference);
  const cachedTheme = cached?.theme;
  if (cached && cachedTheme && !isPreparedRuntimeTheme(cachedTheme)
    && cachedTheme.source === theme.source && samePackage(cached.package, pkg)) {
    return { row: cached, fallback: SOURCE_ERROR };
  }
  const owned: InstalledTheme = {
    package: pkg,
    reference,
    source: theme.source,
    ...(theme.style
      ? { style: { css: theme.style.css, presentation: structuredClone(theme.style.presentation) } }
      : {}),
  };
  return { row: readyRow(reference, pkg, owned, undefined, "remote"), fallback: SOURCE_ERROR };
}

function remoteHintPlan(
  reference: CustomThemeReference,
  descriptorHint: NativeThemeDescriptorHint,
  previous: readonly RuntimeThemeRow[] | undefined,
): Plan {
  const cached = cachedReady(previous, "remote", reference);
  if (cached && cached.theme && isPreparedRuntimeTheme(cached.theme)
    && sameHint(cached.descriptorHint, descriptorHint)) {
    return { row: cached, fallback: RESOURCE_ERROR };
  }
  return {
    row: pendingRow(reference, null, descriptorHint, "remote"),
    fallback: RESOURCE_ERROR,
    load: async (signal) => {
      const descriptor = await loadRemoteThemeDescriptor(reference, descriptorHint, signal);
      const load = createRemoteThemeAssetLoader(reference, descriptorHint, descriptor);
      if (!sameReference(descriptor.reference, reference)) throw mismatch();
      return { theme: preparedTheme(descriptor, load), package: descriptor.package, descriptorHint };
    },
  };
}

function remotePlans(
  legacy: readonly InstalledTheme[],
  hints: readonly PreparedThemeHint[],
  previous: readonly RuntimeThemeRow[] | undefined,
): Plan[] {
  if (!Array.isArray(legacy) || !Array.isArray(hints)
    || legacy.length + hints.length > MAX_RUNTIME_THEME_ROWS) invalid();
  const identities = new Set<string>();
  const claim = (reference: CustomThemeReference) => {
    const identity = `${reference.id}@${reference.version}`;
    if (identities.has(identity)) invalid();
    identities.add(identity);
  };
  const plans: Plan[] = [];
  for (const theme of legacy) {
    const reference = validateCustomThemeReference(theme?.reference);
    if (!reference) invalid();
    claim(reference);
    plans.push(remoteLegacyPlan(theme, reference, previous));
  }
  for (const hint of hints) {
    const reference = validateCustomThemeReference(hint?.reference);
    const descriptorHint = parseNativeThemeDescriptorHint(hint?.descriptorHint);
    if (!reference || !descriptorHint) invalid();
    claim(reference);
    plans.push(remoteHintPlan(reference, descriptorHint, previous));
  }
  return plans;
}

/**
 * Immediate phone rows: legacy definitions are ready, hinted references are pending with no
 * package until their descriptor is verified. No network happens here.
 */
export function pendingRemoteThemeCatalog(
  legacy: readonly InstalledTheme[],
  hints: readonly PreparedThemeHint[],
  previousRows: readonly RuntimeThemeRow[] = [],
): RuntimeThemeRow[] {
  return remotePlans(legacy, hints, previousRows).map((plan) => plan.row);
}

/**
 * Hydrates a phone catalog against same-origin theme-resource clients. Rows keep wire order
 * (legacy definitions, then hints). A changed hint invalidates the cached prepared row; abort
 * rejects the whole call and never turns a row unavailable. The caller must drop `previousRows`
 * on session or authority change; rows are memory-only and never serialized.
 */
export async function hydrateRemoteThemeCatalog(
  legacy: readonly InstalledTheme[],
  hints: readonly PreparedThemeHint[],
  signal: AbortSignal,
  previousRows: readonly RuntimeThemeRow[] = [],
): Promise<RuntimeThemeRow[]> {
  const plans = remotePlans(legacy, hints, previousRows);
  return settle(plans, signal, "remote");
}

async function settle(
  plans: Plan[],
  signal: AbortSignal,
  authority: RuntimeThemeAuthority,
): Promise<RuntimeThemeRow[]> {
  active(signal);
  const rows: RuntimeThemeRow[] = [];
  // Serialize descriptor reads so one phone does not exhaust the server's two read slots.
  for (const { row, load, fallback } of plans) {
    active(signal);
    if (!load) { rows.push(row); continue; }
    try {
      const loaded = await load(signal);
      active(signal);
      rows.push(readyRow(row.reference, loaded.package, loaded.theme, loaded.descriptorHint, authority));
    } catch (error) {
      if (isAbort(error) || signal.aborted) throw aborted();
      rows.push(unavailableRow(row.reference, row.package, safeError(error, fallback), authority));
    }
  }
  return rows;
}
