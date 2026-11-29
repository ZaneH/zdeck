import { useEffect, useRef, useState } from "react";
import { themeErrorMessage } from "./customThemes";
import type { InstalledTheme } from "./nativeTheme";
import { hydrateRemoteThemeCatalog, pendingRemoteThemeCatalog } from "./runtimeThemes";
import type { RuntimeTheme, RuntimeThemeRow } from "./runtimeThemes";
import type { PreparedThemeHint } from "./themeResourceHint";

export interface RemoteThemeCatalog {
  rows: RuntimeThemeRow[];
  themes: RuntimeTheme[];
  /** First genuine row or request failure; null while pending or ready. */
  error: string | null;
  /** Re-requests only the rows that failed, reusing ready rows. No-op while disabled. */
  retry: () => void;
  /** True while a retry is in flight; disables the retry control. */
  pending: boolean;
}

interface CatalogState {
  enabled: boolean;
  authority: string;
  signature: string;
  rows: RuntimeThemeRow[];
  error: string | null;
}

const EMPTY: CatalogState = { enabled: false, authority: "", signature: "", rows: [], error: null };

/**
 * Canonical identity of one catalog request. Snapshot arrays are rebuilt on every poll, so the
 * caller's array/object identity is ignored; only a new reference, source, package or hint may
 * invalidate a prepared row. Routine plugin/deck updates therefore never abort a pending fetch.
 */
export function remoteThemeCatalogSignature(
  legacy: readonly InstalledTheme[],
  hints: readonly PreparedThemeHint[],
): string {
  return JSON.stringify([
    legacy.map((theme) => [
      theme?.reference?.id, theme?.reference?.version, theme?.reference?.digest,
      theme?.source, theme?.package ? JSON.stringify(theme.package) : null,
    ]),
    hints.map((hint) => [
      hint?.reference?.id, hint?.reference?.version, hint?.reference?.digest,
      hint?.descriptorHint?.validatorVersion, hint?.descriptorHint?.descriptorDigest,
      hint?.descriptorHint?.descriptorBytes,
    ]),
  ]);
}

function immediateRows(
  legacy: readonly InstalledTheme[],
  hints: readonly PreparedThemeHint[],
  previous: readonly RuntimeThemeRow[],
): RuntimeThemeRow[] {
  try {
    return pendingRemoteThemeCatalog(legacy, hints, previous);
  } catch {
    // The wire parser rejects this before render; stay blank rather than crash the phone.
    return [];
  }
}

const rowError = (rows: readonly RuntimeThemeRow[]): string | null =>
  rows.find((row) => row.status === "unavailable" && row.error)?.error ?? null;

/**
 * Hydrates only the verified descriptors of the deck's existing phone snapshot.
 *
 * `enabled` is the caller's authorization boundary: it must be true only while the desktop
 * connection is active and the deck exists. On any false edge the hook aborts its request and
 * drops every prepared row, so a revoked, denied, expired, pending, or disconnected session can
 * never paint a previously prepared package. A later active phase needs a fresh authority epoch.
 *
 * `authorityKey` names the connection behind the same enabled phase. Changing it drops all rows
 * and fetches again. The phone connection is currently one per mounted app, so the active edge
 * and unmount already delimit authority; a future multiplexed connection must pass a new key.
 */
export function useRemoteThemeCatalog(
  legacy: readonly InstalledTheme[],
  hints: readonly PreparedThemeHint[],
  enabled: boolean,
  authorityKey: string,
): RemoteThemeCatalog {
  const signature = remoteThemeCatalogSignature(legacy, hints);
  const [state, setState] = useState<CatalogState>(EMPTY);
  const stateRef = useRef(state);
  const commit = (next: CatalogState) => {
    stateRef.current = next;
    setState(next);
  };
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  // A ref, not React state, so two calls in one tick cannot schedule two requests.
  const retrying = useRef(false);
  const retry = () => {
    if (!enabled || retrying.current) return;
    const current = stateRef.current;
    if (!current.enabled || current.authority !== authorityKey || current.signature !== signature) return;
    retrying.current = true;
    setPending(true);
    // Failed rows are not cached, so pendingRemoteThemeCatalog turns them back into pending rows
    // while keeping every ready row from this authority.
    commit({ ...current, rows: immediateRows(legacy, hints, current.rows), error: null });
    setAttempt((value) => value + 1);
  };

  const sameAuthority = state.enabled && state.authority === authorityKey;
  let rows: RuntimeThemeRow[];
  if (!enabled) rows = [];
  else if (!sameAuthority) rows = immediateRows(legacy, hints, []);
  else if (state.signature === signature) rows = state.rows;
  // A changed input must not paint the previous package while its replacement is pending.
  else rows = immediateRows(legacy, hints, state.rows);
  const error = enabled && sameAuthority && state.signature === signature ? state.error : null;

  useEffect(() => {
    const controller = new AbortController();
    if (!enabled) {
      commit({ enabled: false, authority: authorityKey, signature, rows: [], error: null });
      retrying.current = false;
      setPending(false);
      return () => controller.abort();
    }
    const committed = stateRef.current;
    // Ready rows are reusable only inside the same authority; a new epoch drops everything.
    const previousRows = committed.enabled && committed.authority === authorityKey
      ? committed.rows : [];
    const pending = immediateRows(legacy, hints, previousRows);
    if (!committed.enabled || committed.authority !== authorityKey || committed.signature !== signature) {
      commit({ enabled: true, authority: authorityKey, signature, rows: pending, error: null });
    }
    hydrateRemoteThemeCatalog(legacy, hints, controller.signal, previousRows).then(
      (nextRows) => {
        if (controller.signal.aborted) return;
        retrying.current = false;
        setPending(false);
        commit({ enabled: true, authority: authorityKey, signature, rows: nextRows, error: rowError(nextRows) });
      },
      (reason) => {
        if (controller.signal.aborted) return;
        retrying.current = false;
        setPending(false);
        commit({
          enabled: true, authority: authorityKey, signature,
          rows: immediateRows(legacy, hints, previousRows),
          error: themeErrorMessage(reason),
        });
      },
    );
    return () => {
      controller.abort();
      retrying.current = false;
    };
  }, [enabled, authorityKey, signature, attempt]);

  return {
    rows,
    themes: rows.flatMap((row) => (row.status === "ready" && row.theme ? [row.theme] : [])),
    error,
    retry,
    pending,
  };
}
