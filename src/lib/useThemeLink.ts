import { useEffect, useState } from "react";
import { nativeAvailable } from "./native";
import {
  EMPTY_THEME_LINK,
  themeLinkDismiss,
  themeLinkError,
  themeLinkListen,
  themeLinkRetry,
  themeLinkView,
} from "./nativeThemeLink";
import type { ThemeLinkView } from "./nativeThemeLink";

type Update = (current: ThemeLinkView) => ThemeLinkView;

export interface ThemeLinkSession {
  start: () => void;
  dispose: () => void;
  dismiss: (reviewId: string | null) => Promise<void>;
  retry: (reviewId: string) => Promise<void>;
}

/** Native link state is fetched after subscribing, so startup links are not missed. */
export function createThemeLinkSession(apply: (update: Update) => void): ThemeLinkSession {
  let sequence = 0;
  let subscription = 0;
  let active = false;
  let unlisten: (() => void) | undefined;

  const refresh = async () => {
    if (!nativeAvailable()) return;
    const ticket = ++sequence;
    try {
      const next = await themeLinkView();
      if (active && ticket === sequence) apply(() => next);
    } catch (error) {
      if (active && ticket === sequence) apply(() => ({ ...EMPTY_THEME_LINK, error: themeLinkError(error) }));
    }
  };

  const start = () => {
    if (active || !nativeAvailable()) return;
    active = true;
    const current = ++subscription;
    const subscribed = () => active && current === subscription;
    void themeLinkListen(() => { if (subscribed()) void refresh(); })
      .then((stop) => {
        if (subscribed()) {
          unlisten = stop;
          void refresh();
        } else {
          stop();
        }
      })
      .catch(() => {
        if (subscribed()) {
          apply(() => ({ ...EMPTY_THEME_LINK, error: "Native theme link notifications are unavailable. Reload the desktop app before opening another link." }));
        }
      });
  };

  const dispose = () => {
    active = false;
    subscription++;
    sequence++;
    unlisten?.();
    unlisten = undefined;
  };

  // A reply older than the newest request never overwrites a newer review or its error state.
  const settle = async (action: () => Promise<void>) => {
    const ticket = ++sequence;
    try {
      await action();
      if (active) await refresh();
    } catch (error) {
      if (active && ticket === sequence) apply((current) => ({ ...current, error: themeLinkError(error) }));
    }
  };

  return {
    start,
    dispose,
    dismiss: (reviewId) => settle(() => themeLinkDismiss(reviewId)),
    retry: (reviewId) => settle(() => themeLinkRetry(reviewId)),
  };
}

export function useThemeLink(enabled: boolean) {
  const [view, setView] = useState<ThemeLinkView>(EMPTY_THEME_LINK);
  const [session] = useState(() => createThemeLinkSession(setView));

  useEffect(() => {
    if (!enabled || !nativeAvailable()) return;
    session.start();
    return () => session.dispose();
  }, [enabled, session]);

  return { view, dismiss: session.dismiss, retry: session.retry };
}
