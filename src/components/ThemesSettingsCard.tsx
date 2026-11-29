import { useEffect, useRef, useState } from "react";
import { Upload } from "lucide-react";
import { parseThemePackageBytes } from "../lib/themePackage";
import type { CustomThemeReference, ThemePackage } from "../lib/themePackage";
import {
  customThemeStyle,
  referenceKey,
  themeErrorMessage,
} from "../lib/customThemes";
import type { InstalledTheme, RuntimeTheme, ThemeAdapter } from "../lib/customThemes";
import type { RuntimeThemeRow } from "../lib/runtimeThemes";
import type { ThemeLinkView } from "../lib/nativeThemeLink";
import { ControlTile } from "./ControlTile";
import { StyledControlSurface } from "./StyledControlSurface";
import { parseThemeSource } from "../lib/nativeTheme";
import { ACCENTS, type Control } from "../lib/types";

const PREVIEW_CONTROLS: Control[] = [
  { id: "theme-preview-button", action: "media-play-pause", label: "Play / pause" },
  { id: "theme-preview-volume", action: "volume", label: "Level", volume: 62 },
];

export function ThemesSettingsCard({
  adapter,
  themes,
  catalogRows,
  loading,
  loadError,
  onRefresh,
  onUseTheme,
  isInUse,
  link,
  onLinkDismiss,
  onLinkRetry,
}: {
  adapter: ThemeAdapter;
  themes: RuntimeTheme[];
  /** Exact catalog rows when available; legacy stories and adapters fall back to `themes`. */
  catalogRows?: RuntimeThemeRow[];
  loading: boolean;
  loadError: string | null;
  onRefresh: () => Promise<void>;
  /** Explicit "Use for deck"; installing never applies by itself. */
  onUseTheme?: (theme: RuntimeTheme) => void;
  isInUse?: (reference: CustomThemeReference) => boolean;
  /** A native registry link preview. Installing and applying stay explicit. */
  link?: ThemeLinkView | null;
  onLinkDismiss?: (reviewId: string | null) => void;
  onLinkRetry?: (reviewId: string) => void;
}) {
  const [preview, setPreview] = useState<{
    source: string;
    package: ThemePackage;
    style?: InstalledTheme["style"];
    linkId?: string;
    sha256?: string;
  } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showLinkProgress, setShowLinkProgress] = useState(false);
  const closedLink = useRef<string | null>(null);
  const available = adapter.available();
  const linkReview = link?.review ?? null;
  const linkSource = link?.source ?? null;
  const linkBusy = link?.busy ?? false;
  const linkWaiting = !!linkReview && !!linkSource && !!preview && preview.linkId !== linkReview.reviewId;

  // Short downloads resolve before the text can be read; only a real wait gets progress text.
  useEffect(() => {
    if (!linkBusy) {
      setShowLinkProgress(false);
      return;
    }
    const timer = setTimeout(() => setShowLinkProgress(true), 700);
    return () => clearTimeout(timer);
  }, [linkBusy]);

  // A native link only fills the same local preview; it never installs or applies.
  useEffect(() => {
    if (!linkReview || !linkSource || preview || busy || linkReview.reviewId === closedLink.current) return;
    const pkg = parseThemePackageBytes(new TextEncoder().encode(linkSource));
    if (!pkg || pkg.id !== linkReview.id || pkg.version !== linkReview.version) {
      setError("The native theme link response was invalid. Nothing was installed.");
      return;
    }
    setError(null);
    setPreview({ source: linkSource, package: pkg, linkId: linkReview.reviewId, sha256: linkReview.sha256 });
  }, [linkReview, linkSource, preview, busy]);

  useEffect(() => {
    if (preview?.linkId && linkReview?.reviewId !== preview.linkId) setPreview(null);
  }, [linkReview, preview?.linkId]);

  const choose = async () => {
    if (busy || !available) return;
    setError(null);
    setBusy("choose");
    try {
      const source = await adapter.pick();
      if (source === null) return;
      const decoded = parseThemeSource(source);
      if (!decoded) {
        setPreview(null);
        setError("That file is not a valid theme package.");
        return;
      }
      setPreview(decoded);
    } catch (value) {
      setError(themeErrorMessage(value));
    } finally {
      setBusy(null);
    }
  };

  const install = async () => {
    if (!preview || busy) return;
    setError(null);
    setBusy("install");
    const linkId = preview.linkId;
    try {
      await adapter.install(preview.source);
      if (linkId) {
        closedLink.current = linkId;
        onLinkDismiss?.(linkId);
      }
      setPreview(null);
      await onRefresh();
    } catch (value) {
      setError(themeErrorMessage(value));
    } finally {
      setBusy(null);
    }
  };

  const cancelPreview = () => {
    if (preview?.linkId) {
      closedLink.current = preview.linkId;
      onLinkDismiss?.(preview.linkId);
    }
    setPreview(null);
  };

  const remove = async (reference: CustomThemeReference) => {
    if (busy || (isInUse?.(reference) ?? false)) return;
    setError(null);
    setBusy(`remove:${referenceKey(reference)}`);
    try {
      await adapter.remove(reference);
      await onRefresh();
    } catch (value) {
      setError(themeErrorMessage(value));
    } finally {
      setBusy(null);
    }
  };

  // Pending and unavailable rows keep their known summary so the list does not jump while the
  // exact resources load or fail; only a ready row can be applied.
  const rows = catalogRows
    ? catalogRows.map((row) => ({
      reference: row.reference,
      package: row.package,
      status: row.status,
      theme: row.theme,
      error: row.error,
    }))
    : themes.map((theme) => ({
      reference: theme.reference,
      package: theme.package,
      status: "ready" as const,
      theme,
      error: null,
    }));

  return (
    <section className="settings-card" aria-labelledby="themes-heading">
      <h2 id="themes-heading">Installed themes</h2>
      <p className="muted">
        Import a JSON theme or a CSS-only archive. Preview, install and apply are separate steps.
      </p>
      {error ? <p className="settings-error" role="alert">{error}</p> : null}
      {loadError ? (
        <p className="settings-error" role="alert">
          {loadError}{" "}
          <button type="button" className="button secondary small" disabled={loading} onClick={() => void onRefresh()}>
            Retry
          </button>
        </p>
      ) : null}
      {!available ? (
        <p className="field-note" role="status">Importing themes requires the desktop app.</p>
      ) : null}

      {link?.error ? (
        <div className="settings-error" role="alert">
          <p>{link.error}</p>
          <div className="settings-actions">
            {linkReview && onLinkRetry ? (
              <button type="button" className="button secondary small" disabled={linkBusy}
                onClick={() => onLinkRetry(linkReview.reviewId)}>
                Retry
              </button>
            ) : null}
            <button type="button" className="button secondary small"
              onClick={() => onLinkDismiss?.(linkReview?.reviewId ?? null)}>
              Dismiss
            </button>
          </div>
        </div>
      ) : null}
      {linkBusy && showLinkProgress ? (
        <p className="field-note" role="status">
          Downloading and validating the linked theme…{" "}
          <button type="button" className="button secondary small"
            onClick={() => onLinkDismiss?.(linkReview?.reviewId ?? null)}>
            Dismiss
          </button>
        </p>
      ) : null}
      {linkWaiting ? (
        <p className="field-note" role="status">
          A registry theme link is ready. Cancel this preview to review it.{" "}
          <button type="button" className="button secondary small"
            onClick={() => onLinkDismiss?.(linkReview?.reviewId ?? null)}>
            Dismiss link
          </button>
        </p>
      ) : null}

      {preview ? (
        <div className="theme-preview" data-theme={preview.package.appearance.base}
          data-appearance={preview.package.appearance.base} data-custom-theme="true"
          data-custom-motif={preview.package.appearance.motif}
          style={customThemeStyle(preview.package) ?? undefined}>
          <div className="theme-preview-heading">
            <div>
              <p className="theme-preview-name">{preview.package.name}</p>
              <p className="field-note">
                {preview.package.id} {preview.package.version} · {preview.package.author} · {preview.package.license}
              </p>
            </div>
          </div>
          <p className="field-note">
            {preview.linkId
              ? "Preview only. Nothing has been installed or applied; installing and applying remain explicit."
              : "Preview only. No appearance has been saved."}
          </p>
          {preview.linkId && preview.sha256 ? (
            <p className="field-note">Registry link SHA-256 <code>{preview.sha256}</code></p>
          ) : null}
          <StyledControlSurface title={`${preview.package.name} theme preview`} accent={ACCENTS[0].value}
            theme={{ appearance: preview.package.appearance.base, custom: null, missing: false,
              style: customThemeStyle(preview.package) ?? {}, motif: preview.package.appearance.motif, surface: preview.style }}>
            <div className="theme-preview-grid">
              {PREVIEW_CONTROLS.map((control) => (
                <ControlTile key={control.id} control={control} variant="editor"
                  appearance={preview.package.appearance.base} presentationProfile={preview.style?.presentation} volume={62} />
              ))}
            </div>
          </StyledControlSurface>
          <div className="theme-preview-actions">
            <button type="button" className="button primary" disabled={!!busy} onClick={() => void install()}>
              Install theme
            </button>
            <button type="button" className="button secondary" disabled={!!busy} onClick={cancelPreview}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      <div className="theme-list">
        {rows.length === 0 && !loading ? <p className="muted">No installed themes yet.</p> : null}
        {rows.map((row) => {
          const inUse = isInUse?.(row.reference) ?? false;
          const pkg = row.theme?.package ?? row.package;
          const key = referenceKey(row.reference);
          return (
            <article key={key} className="theme-row" data-theme-id={row.reference.id} data-theme-status={row.status}>
              <div className="theme-row-copy">
                <p className="theme-row-name">{pkg?.name ?? row.reference.id}</p>
                <p className="theme-row-meta">
                  {pkg
                    ? `${pkg.id} ${pkg.version} · ${pkg.author} · ${pkg.license}`
                    : `${row.reference.id} ${row.reference.version}`}
                </p>
                {pkg ? <p className="theme-row-source">{pkg.source}</p> : null}
                <p className="theme-row-digest">
                  SHA-256 <code>{row.reference.digest}</code>
                </p>
                {row.status === "pending" ? (
                  <p className="field-note">Loading this theme's resources…</p>
                ) : null}
                {row.status === "unavailable" && row.error ? (
                  <p className="settings-error" role="alert">{row.error}</p>
                ) : null}
                {inUse ? <p className="field-note">Used by this deck. Choose a built-in appearance before removing it.</p> : null}
              </div>
              <div className="theme-row-actions">
                {onUseTheme ? (
                  <button type="button" className="button secondary small"
                    disabled={row.status !== "ready" || !row.theme || !!busy}
                    onClick={() => row.theme && onUseTheme(row.theme)}>
                    Use for deck
                  </button>
                ) : null}
                <button type="button" className="button secondary small" disabled={inUse || !!busy}
                  onClick={() => void remove(row.reference)}>
                  Remove
                </button>
              </div>
            </article>
          );
        })}
      </div>

      <div className="theme-import">
        <button type="button" className="button secondary" disabled={!available || !!busy} onClick={() => void choose()}>
          <Upload size={15} aria-hidden="true" /> Import theme file…
        </button>
      </div>
    </section>
  );
}
