import { useEffect, useId, useRef, useState } from "react";
import type { Control } from "../lib/types";
import { customThemeStyle } from "../lib/customThemes";
import type { CustomThemeReference } from "../lib/themePackage";
import { themeReviewFailure } from "../lib/themeAssetReview";
import type { ThemeAssetReviewView, ThemeReviewFailure } from "../lib/themeAssetReview";
import { ControlTile } from "./ControlTile";

const PREVIEW_CONTROLS: Control[] = [
  { id: "asset-review-play", action: "media-play-pause", label: "Play / pause" },
  { id: "asset-review-volume", action: "volume", label: "Level", volume: 62 },
];

type Phase = "inspect" | "installing" | "installed" | "error";

interface ReviewState {
  reviewId: string;
  phase: Phase;
  installed: CustomThemeReference | null;
  failure: ThemeReviewFailure | null;
  cancelBusy: boolean;
  cancelFailure: ThemeReviewFailure | null;
  useBusy: boolean;
  useFailure: string | null;
}

const initialState = (reviewId: string): ReviewState => ({
  reviewId, phase: "inspect", installed: null, failure: null,
  cancelBusy: false, cancelFailure: null, useBusy: false, useFailure: null,
});

export interface ThemeAssetReviewProps {
  /** Strictly parsed native review metadata; no descriptor, asset bytes or paths. */
  review: ThemeAssetReviewView;
  /** Explicit install. Resolving means the exact reviewed reference was installed. */
  onInstall: (reviewId: string) => Promise<void>;
  /** Parent-owned dismissal; the component never hides itself on success. */
  onCancel: (reviewId: string) => Promise<void>;
  /** Explicit second step after install. Never called automatically. */
  onUse?: (reference: CustomThemeReference) => Promise<void> | void;
  /** Required CTA after an expired or stale review; the old review cannot install. */
  onNewReview?: () => void;
}

export function ThemeAssetReview({ review, onInstall, onCancel, onUse, onNewReview }: ThemeAssetReviewProps) {
  const headingId = useId();
  const [state, setState] = useState<ReviewState>(() => initialState(review.reviewId));
  const active = useRef({ id: review.reviewId, generation: 0 });
  const pendingInstall = useRef<number | null>(null);
  const pendingCancel = useRef<number | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // Reset synchronously on review replacement so the old Use/Install state is never shown for
  // the new review. A late completion is ignored here; an accepted native install may still finish.
  if (active.current.id !== review.reviewId) {
    active.current = { id: review.reviewId, generation: active.current.generation + 1 };
    setState(initialState(review.reviewId));
  }
  const current = state.reviewId === review.reviewId ? state : initialState(review.reviewId);
  const live = (ticket: number) => mounted.current && ticket === active.current.generation;

  const install = async () => {
    const ticket = active.current.generation;
    if (pendingCancel.current === ticket || pendingInstall.current === ticket || current.cancelBusy || current.phase === "installing" || current.phase === "installed"
      || current.failure?.newReview || current.failure?.retry === false) return;
    const id = review.reviewId;
    const reference = review.reference;
    pendingInstall.current = ticket;
    setState({ ...initialState(id), phase: "installing" });
    try {
      await onInstall(id);
      if (!live(ticket)) return;
      setState({ ...initialState(id), phase: "installed", installed: reference });
    } catch (value) {
      if (!live(ticket)) return;
      setState({ ...initialState(id), phase: "error", failure: themeReviewFailure(value) });
    } finally {
      if (pendingInstall.current === ticket) pendingInstall.current = null;
    }
  };

  const cancel = async () => {
    const ticket = active.current.generation;
    if (pendingInstall.current === ticket || pendingCancel.current === ticket || current.phase === "installing" || current.cancelBusy) return;
    pendingCancel.current = ticket;
    setState((value) => ({ ...value, cancelBusy: true, cancelFailure: null }));
    try {
      await onCancel(review.reviewId);
      if (live(ticket)) setState((value) => ({ ...value, cancelBusy: false }));
    } catch (error) {
      if (!live(ticket)) return;
      setState((value) => ({ ...value, cancelBusy: false, cancelFailure: themeReviewFailure(error, "cancel") }));
    } finally {
      if (pendingCancel.current === ticket) pendingCancel.current = null;
    }
  };

  const use = async () => {
    if (!onUse || !current.installed || current.useBusy) return;
    const ticket = active.current.generation;
    const reference = current.installed;
    setState((value) => ({ ...value, useBusy: true, useFailure: null }));
    try {
      await onUse(reference);
      if (live(ticket)) setState((value) => ({ ...value, useBusy: false }));
    } catch {
      if (!live(ticket)) return;
      setState((value) => ({ ...value, useBusy: false,
        useFailure: "The theme was installed, but it could not be applied. Choose it again in Installed themes." }));
    }
  };

  const pkg = review.package;
  const tokens = customThemeStyle(pkg) ?? {};
  const installing = current.phase === "installing";
  const installed = current.phase === "installed" && !!current.installed;
  const canInstall = !installing && !installed && !current.cancelBusy
    && !current.failure?.newReview && current.failure?.retry !== false;

  return (
    <section className="settings-card" aria-labelledby={headingId}
      aria-busy={installing || current.cancelBusy || undefined}>
      <h3 id={headingId}>Review theme archive</h3>
      <p className="muted">
        Check this exact metadata and license before installing. Nothing is installed or applied
        until you choose Install theme.
      </p>

      <div className="theme-preview" data-theme={pkg.appearance.base}
        data-appearance={pkg.appearance.base} data-custom-theme="true"
        data-custom-motif={pkg.appearance.motif} style={tokens}>
        <div className="theme-preview-heading">
          <div>
            <p className="theme-preview-name">{pkg.name}</p>
            <p className="field-note">{pkg.id} {pkg.version} · {pkg.author}</p>
          </div>
        </div>
        <p className="field-note">
          Fallback palette preview from the reviewed metadata. Package CSS, fonts and images are
          not loaded.
        </p>
        <div className="theme-preview-grid">
          {PREVIEW_CONTROLS.map((control) => (
            <ControlTile key={control.id} control={control} variant="editor"
              appearance={pkg.appearance.base} volume={62} />
          ))}
        </div>
      </div>

      <dl className="archive-facts">
        <dt>Theme</dt><dd>{pkg.name}</dd>
        <dt>Package</dt><dd>{pkg.id} {pkg.version}</dd>
        <dt>Author</dt><dd>{pkg.author}</dd>
        <dt>License</dt><dd>{pkg.license}</dd>
        <dt>Reference</dt><dd><code>{review.reference.id}@{review.reference.version}</code></dd>
        <dt>SHA-256</dt><dd><code>{review.reference.digest}</code></dd>
        <dt>Contents</dt><dd>{review.assetCount} normalized {review.assetCount === 1 ? "asset" : "assets"}</dd>
      </dl>

      <details className="settings-help">
        <summary className="disclosure">License text</summary>
        <p>
          Declared license: {pkg.license}. The embedded text is archive metadata, not a rights
          attestation.
        </p>
        <p className="field-note">{review.licenseText}</p>
      </details>

      {current.failure ? <p className="settings-error" role="alert">{current.failure.message}</p> : null}
      {current.cancelFailure ? <p className="settings-error" role="alert">{current.cancelFailure.message}</p> : null}
      {installed ? (
        <p className="field-note" role="status">
          Installed this exact theme. Nothing has been applied to a deck.
        </p>
      ) : null}
      {current.useFailure ? <p className="settings-error" role="alert">{current.useFailure}</p> : null}

      <div className="settings-actions">
        {installed && onUse ? (
          <button type="button" className="button primary" disabled={current.useBusy} onClick={() => void use()}>
            Use for deck
          </button>
        ) : null}
        {!installed && current.failure?.newReview && onNewReview ? (
          <button type="button" className="button primary" onClick={onNewReview}>Start new review</button>
        ) : null}
        {!installed && !(current.failure?.newReview && onNewReview) ? (
          <button type="button" className="button primary" disabled={!canInstall} onClick={() => void install()}>
            Install theme
          </button>
        ) : null}
        {!installed ? (
          <button type="button" className="button secondary" disabled={installing || current.cancelBusy}
            onClick={() => void cancel()}>
            Cancel
          </button>
        ) : null}
      </div>
    </section>
  );
}
