import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getStorage } from "./persistence";
import { loadThemePreferences, saveThemePreferences, validateThemePreferences } from "./themeSettings";
import type { ThemePreferences } from "./themeSettings";

let publication: Promise<unknown> = Promise.resolve();
/** Preserve apply order, including when an earlier native save is slow or fails. */
export function publishThemePreferences(value: ThemePreferences): Promise<string | null> {
  if (!validateThemePreferences(value)) return Promise.reject(new Error("Invalid theme settings."));
  const next = publication.then(() => invoke<string | null>("theme_set_settings", { value }));
  publication = next.catch(() => {});
  return next;
}

export function useThemePreferences(native: boolean, appAppearance: "light" | "dark") {
  const [state, setState] = useState(() => loadThemePreferences(getStorage()));
  const [ready, setReady] = useState(!native);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!native) return;
    let active = true;
    setReady(false);
    invoke<{ value: unknown; error: string | null; restored: boolean }>("theme_get_settings").then(result => {
      const restored = validateThemePreferences(result.value);
      if (!restored || typeof result.restored !== "boolean") throw new Error();
      if (!active) return;
      // Native saved values win at startup; migration and an explicit retry keep local choices.
      const localWins = attempt > 0 || !result.restored;
      const values = { ...(localWins ? restored.values : state.value.values) };
      for (const [identity, choices] of Object.entries(localWins ? state.value.values : restored.values)) values[identity] = { ...values[identity], ...choices };
      const value = { values, appAppearance };
      if (!validateThemePreferences(value)) {
        setSyncError("Theme settings exceed the saved settings limit. Existing choices were retained; settings cannot be changed until storage is corrected.");
        return;
      }
      const saved = saveThemePreferences(getStorage(), value);
      setState({ value, error: saved ? null : "Theme settings were not saved in editor storage." });
      setSyncError(result.error);
      setReady(true);
    }).catch(() => { if (active) setSyncError("Saved theme settings could not be read. Retry before changing theme settings."); });
    return () => { active = false; };
    // Controls stay disabled until restoration; changes publish below, without restarting it.
  }, [native, attempt]);

  const value: ThemePreferences = { ...state.value, appAppearance };
  useEffect(() => {
    if (!native || !ready) return;
    let active = true;
    void publishThemePreferences({ ...state.value, appAppearance }).then(warning => {
      if (active) setSyncError(warning);
    }, () => { if (active) setSyncError("Theme settings could not be synchronized or saved. Retry to save current choices."); });
    return () => { active = false; };
  }, [native, ready, state.value, appAppearance, attempt]);

  const change = useCallback((identity: string, setting: string, option: string) => {
    if (!ready) return;
    const value = { ...state.value, appAppearance, values: { ...state.value.values,
      [identity]: { ...state.value.values[identity], [setting]: option } } };
    if (!validateThemePreferences(value)) {
      setState({ ...state, error: "Theme settings limit reached. This choice was not applied." });
      return;
    }
    const saved = saveThemePreferences(getStorage(), value);
    setState({ value, error: saved ? null : "Theme settings were not saved. This choice may not survive a restart." });
  }, [ready, appAppearance, state]);
  const retry = () => {
    if (native) setAttempt(value => value + 1);
    else if (state.loadFailed) setState(loadThemePreferences(getStorage()));
    else {
      const saved = saveThemePreferences(getStorage(), value);
      setState({ value, error: saved ? null : "Theme settings were not saved. This choice may not survive a restart." });
    }
  };
  return { value, change, ready, error: [...new Set([state.error, syncError].filter(Boolean))].join(" "), retry };
}
