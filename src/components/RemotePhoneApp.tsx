import { useEffect, useRef, useState } from "react";
import { effectivePresentation } from "../lib/presentations";
import { controlVolume } from "../lib/actions";
import { activePage, findPage, pageControls } from "../lib/deck";
import { sectionAppearance, sectionStyle } from "../lib/sections";
import {
  deckThemeReferences,
  referenceKey,
  resolveDeckTheme,
  resolveSectionTheme,
} from "../lib/customThemes";
import type { RuntimeTheme } from "../lib/customThemes";
import { applyTheme } from "../lib/theme";
import { useRemotePhone } from "../lib/useRemotePhone";
import { useRemoteThemeCatalog } from "../lib/useRemoteThemeCatalog";
import type { RemotePhase } from "../lib/remotePhone";
import { BrandMark } from "./BrandMark";
import { ControlTile } from "./ControlTile";
import { StyledControlSurface } from "./StyledControlSurface";
import { PhoneNavigationIndicators, PhoneSectionNav, usePhoneNavigation } from "./phoneNavigation";
import { getStorage } from "../lib/persistence";
import {
  loadPhoneDisplay,
  loadPhoneLogo,
  loadPhoneName,
  savePhoneName,
  validateDeviceName,
  savePhoneDisplay,
  savePhoneLogo,
  type PhoneDisplayPreference,
  type PhoneDisplayPreferences,
} from "../lib/phonePreferences";
import { usePhoneViewportTheme } from "../lib/usePhoneViewportTheme";
import {
  applyServiceWorkerUpdate,
  checkForServiceWorkerUpdate,
  hasWaitingServiceWorker,
  SERVICE_WORKER_UPDATE_EVENT,
} from "../lib/pwa";
import type { ServiceWorkerUpdateCheck } from "../lib/pwa";
import { UpdateBanner } from "./UpdateBanner";
import { HelpTooltip } from "./HelpTooltip";

const SETTINGS_PAGE_ID = "__zdeck_settings__";

function terminalMessage(phase: RemotePhase): string | null {
  switch (phase) {
    case "denied":
      return "The desktop denied this phone. Create a fresh pairing code or link in desktop Settings and try again.";
    case "expired":
      return "This approval expired. Create a fresh pairing code or link in desktop Settings and try again.";
    case "revoked":
      return "This phone was removed. Create a fresh pairing code or link in desktop Settings and try again.";
    default:
      return null;
  }
}

function connectionLabel(phase: RemotePhase): string {
  switch (phase) {
    case "active":
      return "Connected";
    case "disconnected":
    case "signedout":
      return "Disconnected";
    case "connecting":
      return "Connecting…";
    default:
      return "Offline";
  }
}

function stateLabel(state: string): string {
  switch (state) {
    case "pending":
      return "Pending";
    case "confirmed":
      return "Confirmed";
    case "not_applied":
      return "Not applied";
    case "failed":
      return "Failed";
    case "unknown":
      return "Unknown";
    case "info":
      return "Info";
    default:
      return state;
  }
}

function InstallHelp() {
  return (
    <details className="remote-install">
      <summary>Install help</summary>
      <div>
        <p>
          <strong>iPhone:</strong> open the root HTTPS address in Safari, then
          Share → Add to Home Screen. Launch the installed app and enter a fresh
          pairing code or paste a link there: Safari, Brave, and the installed app can have
          separate pairing sessions. Pair inside the installed app rather than
          relying on the browser session.
        </p>
        <p>
          <strong>Android:</strong> use your browser's install menu to add the app
          to your home screen, then enter a fresh pairing code or paste a link inside it.
        </p>
        <p>Keep Tailscale connected and the desktop app running.</p>
      </div>
    </details>
  );
}

export function PhoneDisplaySettings({
  logo,
  display,
  onLogoChange,
  onDisplayChange,
}: {
  logo: { showLogo: boolean; error: string | null };
  display: PhoneDisplayPreference;
  onLogoChange: (showLogo: boolean) => void;
  onDisplayChange: (key: keyof PhoneDisplayPreferences, value: boolean) => void;
}) {
  return (
    <section className="settings-card" aria-labelledby="phone-display-heading">
      <h2 id="phone-display-heading" className="settings-heading">
        Display
        <HelpTooltip label="About phone display">
          Page labels name the current page; section labels name each group of controls. Remove outer spacing reduces the margins around control sections. Full-width section backgrounds extend to the sides of the screen. These choices are independent; Settings and pairing keep their normal layout, and controls stay clear of safe-area insets.
        </HelpTooltip>
      </h2>
      <label className="desktop-close-choice">
        <input type="checkbox" checked={logo.showLogo} onChange={(event) => onLogoChange(event.target.checked)} />
        <span>Show zDeck logo</span>
      </label>
      <label className="desktop-close-choice">
        <input type="checkbox" checked={display.removeOuterSpacing} onChange={(event) =>
          onDisplayChange("removeOuterSpacing", event.target.checked)} />
        <span>Remove outer spacing</span>
      </label>
      <label className="desktop-close-choice">
        <input type="checkbox" checked={display.fullWidthBackgrounds} onChange={(event) =>
          onDisplayChange("fullWidthBackgrounds", event.target.checked)} />
        <span>Full-width section backgrounds</span>
      </label>
      <label className="desktop-close-choice">
        <input type="checkbox" checked={display.showPageLabels} onChange={(event) =>
          onDisplayChange("showPageLabels", event.target.checked)} />
        <span>Show page labels</span>
      </label>
      <label className="desktop-close-choice">
        <input type="checkbox" checked={display.showSectionLabels} onChange={(event) =>
          onDisplayChange("showSectionLabels", event.target.checked)} />
        <span>Show section labels</span>
      </label>
      {display.error ? <p className="remote-error" role="alert">{display.error}</p> : null}
      {logo.error ? <p className="remote-error" role="alert">{logo.error}</p> : null}
    </section>
  );
}

function PairingScreen({
  phase,
  invite,
  name,
  setName,
  nameError,
  manualLink,
  setManualLink,
  pairingError,
  statusText,
  warning,
  submit,
}: {
  phase: RemotePhase;
  invite: string | null;
  name: string;
  setName: (value: string) => void;
  nameError: string | null;
  manualLink: string;
  setManualLink: (value: string) => void;
  pairingError: string | null;
  statusText: string;
  warning: string | null;
  submit: () => void;
}) {
  const terminal = terminalMessage(phase);
  const signedOut = phase === "signedout";
  return (
    <div className="remote-app">
      <header className="phone-header remote-header">
        <div className="phone-brand"><BrandMark /></div>
      </header>
      <main className="remote-pair" id="main">
        <h1>{signedOut ? "Disconnected on this phone" : "Connect your phone"}</h1>
        <p className="remote-lead">
          {signedOut
            ? "Automatic reconnect is paused on this phone. The desktop may still list it until you revoke it in Settings → Phone connection. Enter a fresh pairing code or link to connect again."
            : "Approve this phone in the desktop app before it can control your saved deck. Nothing runs on the desktop until you press a control here."}
        </p>
        {signedOut && statusText ? (
          <p className="remote-status" role="status" aria-live="polite">{statusText}</p>
        ) : null}
        {terminal ? <p className="remote-error" role="alert">{terminal}</p> : null}
        {warning ? <p className="remote-warning" role="alert">{warning}</p> : null}

        <label className="field">
          <span>Device name</span>
          <input
            type="text"
            value={name}
            maxLength={128}
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
          />
        </label>

        {nameError ? <p className="remote-error" role="alert">{nameError}</p> : null}

        {invite ? (
          <p className="remote-captured">Pairing link captured from this address.</p>
        ) : (
          <label className="field">
            <span>Pairing link or code</span>
            <input
              type="text"
              value={manualLink}
              autoComplete="off"
              spellCheck={false}
              placeholder="6-character code or https://…/#/pair?invite=…"
              maxLength={4096}
              onChange={(event) => setManualLink(event.target.value)}
            />
          </label>
        )}

        {pairingError ? <p className="remote-error" role="alert">{pairingError}</p> : null}

        <button
          type="button"
          className="button primary"
          disabled={phase === "requesting"}
          onClick={submit}
        >
          {phase === "requesting" ? "Requesting…" : "Request approval"}
        </button>

        {!signedOut && statusText ? (
          <p className="remote-status" role="status" aria-live="polite">{statusText}</p>
        ) : null}

        <InstallHelp />
      </main>
    </div>
  );
}

export function RemotePhoneApp({ initialInvite }: { initialInvite: string | null }) {
  const remote = useRemotePhone(initialInvite);
  const [namePreference, setNamePreference] = useState(() => loadPhoneName(getStorage()));
  const [name, setName] = useState(namePreference.name);
  const [manualLink, setManualLink] = useState("");
  const [targets, setTargets] = useState<Record<string, number>>({});
  const [showSettings, setShowSettings] = useState(false);
  const [updateCheck, setUpdateCheck] = useState<ServiceWorkerUpdateCheck | undefined>(undefined);
  const [updateActivity, setUpdateActivity] = useState<"idle" | "checking" | "applying">("idle");
  const [logoPreference, setLogoPreference] = useState(() => loadPhoneLogo(getStorage()));
  const [displayPreference, setDisplayPreference] = useState(() => loadPhoneDisplay(getStorage()));
  const selectPage = (id: string) => {
    setShowSettings(id === SETTINGS_PAGE_ID);
    if (id !== SETTINGS_PAGE_ID) remote.setPage(id);
  };
  const updateDisplay = (key: keyof PhoneDisplayPreferences, value: boolean) => {
    setDisplayPreference((current) => {
      const { error: _error, ...preferences } = current;
      const next = { ...preferences, [key]: value };
      const saved = savePhoneDisplay(getStorage(), next);
      return { ...next, error: saved ? null : "The display preferences were not saved. They only apply for this session." };
    });
  };
  const scrollerRef = useRef<HTMLElement>(null);
  const deck = remote.deck;
  const page = deck
    ? (remote.pageId ? findPage(deck, remote.pageId) ?? activePage(deck) : activePage(deck))
    : null;
  const accent = deck?.accent;
  const catalogEnabled = remote.phase === "active" && deck !== null;
  const referenced = new Set(deck ? deckThemeReferences(deck).map(referenceKey) : []);
  // Only the deck's own references are fetched; the wire may carry unrelated rows.
  const catalogLegacy = referenced.size
    ? (remote.externalThemes ?? []).filter((item) => referenced.has(referenceKey(item.reference)))
    : [];
  const catalogHints = referenced.size
    ? (remote.preparedThemes ?? []).filter((item) => referenced.has(referenceKey(item.reference)))
    : [];
  const catalog = useRemoteThemeCatalog(catalogLegacy, catalogHints, catalogEnabled, "phone");
  const externalThemes: RuntimeTheme[] = catalog.themes;
  const themeError = remote.themeError || catalog.error;
  const pendingThemeKeys = new Set(
    catalog.rows.filter((row) => row.status === "pending").map((row) => referenceKey(row.reference)),
  );
  const deckTheme = deck ? resolveDeckTheme(deck, externalThemes, remote.themeSettings) : null;
  const theme = deckTheme?.appearance;
  // Unconditional: this component returns early for pairing, so keep the hook above those paths.
  useEffect(() => {
    if (theme && accent) applyTheme(theme, accent);
  }, [theme, accent, remote.externalThemes, deck?.customTheme?.digest]);
  const navigation = usePhoneNavigation({
    pageId: showSettings ? SETTINGS_PAGE_ID : page?.id ?? "",
    pageIds: [...(deck?.pages.map((item) => item.id) ?? []), SETTINGS_PAGE_ID],
    sectionIds: showSettings ? [] : page?.sections.map((section) => section.id) ?? [],
    onPageChange: selectPage,
    scrollerRef,
  });

  const surfaceSection = page?.sections[navigation.sectionIndex] ?? page?.sections[0];
  const surface = deck && surfaceSection ? resolveSectionTheme(deck, surfaceSection, externalThemes, remote.themeSettings) : null;
  usePhoneViewportTheme(scrollerRef, surface);

  useEffect(() => {
    let cancelled = false;
    const onReady = () => setUpdateCheck({ status: "ready" });
    window.addEventListener(SERVICE_WORKER_UPDATE_EVENT, onReady);
    void hasWaitingServiceWorker().then((waiting) => {
      if (!cancelled && waiting) setUpdateCheck({ status: "ready" });
    });
    return () => {
      cancelled = true;
      window.removeEventListener(SERVICE_WORKER_UPDATE_EVENT, onReady);
    };
  }, []);

  const secure =
    typeof window !== "undefined" && window.location.protocol === "https:";

  const pairing =
    remote.phase === "unpaired" ||
    remote.phase === "requesting" ||
    remote.phase === "denied" ||
    remote.phase === "expired" ||
    remote.phase === "revoked" ||
    remote.phase === "signedout";
  const reloadBlockedReason =
    remote.busyControlId !== null
      ? "Finish the control action before reloading."
      : remote.warning
        ? "An unresolved action result would be lost. Check the desktop first."
        : null;
  const bannerBlockedReason = pairing || remote.phase === "pending"
    ? "Finish pairing before reloading."
    : reloadBlockedReason;

  const checkUpdate = async () => {
    if (updateActivity !== "idle") return;
    setUpdateActivity("checking");
    setUpdateCheck(await checkForServiceWorkerUpdate());
    setUpdateActivity("idle");
  };

  const reloadForUpdate = async () => {
    if (updateActivity !== "idle" || reloadBlockedReason) return;
    setUpdateActivity("applying");
    const result = await applyServiceWorkerUpdate();
    if (result.status === "failed") {
      setUpdateCheck(result);
      setUpdateActivity("idle");
    }
  };

  const renderSurface = () => {
    if (!secure) {
      return (
      <div className="remote-app">
        <div className="remote-pair" id="main">
          <BrandMark />
          <h1>HTTPS required</h1>
          <p className="remote-lead">
            Open this phone app through its HTTPS address. Pairing and actions are
            disabled over plain HTTP.
          </p>
        </div>
      </div>
    );
  }

    if (pairing) {
      return (
      <PairingScreen
        phase={remote.phase}
        invite={remote.invite}
        name={name}
        setName={setName}
        nameError={namePreference.error}
        manualLink={manualLink}
        setManualLink={setManualLink}
        pairingError={remote.pairingError}
        statusText={remote.statusText}
        warning={remote.warning}
        submit={() => {
          if (!validateDeviceName(name)) {
            const saved = savePhoneName(getStorage(), name);
            setNamePreference({ name: name.trim(), error: saved ? null : "The device name was not saved. It only applies for this session." });
          }
          remote.submitPairing(remote.invite ?? manualLink, name);
          setManualLink("");
        }}
      />
    );
  }

    if (remote.phase === "pending") {
      return (
      <div className="remote-app">
        <header className="phone-header remote-header">
          <div className="phone-brand"><BrandMark /></div>
        </header>
        <main className="remote-pair" id="main">
          <h1>Approve this phone in desktop Settings</h1>
          <p className="remote-lead">
            This phone is waiting. In the desktop app, open Settings → Phone
            connection and approve “{name.trim() || namePreference.name}”.
          </p>
          <button type="button" className="button secondary" onClick={() => remote.cancelPairing()}>
            Cancel
          </button>
          <p className="remote-status" role="status" aria-live="polite">{remote.statusText}</p>
        </main>
      </div>
    );
  }

    if (!deck || !page || !surface || !surfaceSection) {
      return (
      <div className="remote-app">
        <header className="phone-header remote-header">
          <div className="phone-brand"><BrandMark /></div>
          <span className="remote-connection" data-state={remote.phase}>
            {connectionLabel(remote.phase)}
          </span>
        </header>
        <main className="remote-pair" id="main">
          <h1>Connecting to the desktop…</h1>
          <p className="remote-status" role="status" aria-live="polite">{remote.statusText}</p>
          <button type="button" className="button secondary" onClick={() => remote.disconnect()}>
            Disconnect this phone
          </button>
          <p className="remote-status">
            Disconnecting affects only this phone. The desktop keeps its approval until you revoke it there.
          </p>
        </main>
      </div>
    );
  }

    const active = remote.phase === "active";
    const fullWidthBackgrounds = active && !showSettings && displayPreference.fullWidthBackgrounds;
    const removeOuterSpacing = active && !showSettings && displayPreference.removeOuterSpacing;
    const controlsDisabled = !active || remote.busyControlId !== null;
    const transientCommand = active && remote.busyControlId !== null;
    const latestActivity = remote.activity[0];

    return (
    <div className="remote-app" data-state={remote.phase} data-appearance={surface.appearance}
      data-custom-theme={surface.custom ? "true" : undefined}
      data-custom-motif={surface.motif ?? undefined}
      data-phone-full-width={fullWidthBackgrounds ? "true" : undefined}
      data-phone-remove-spacing={removeOuterSpacing ? "true" : undefined}
      style={{ ...sectionStyle(surfaceSection), ...surface.style }}>
      <header className="phone-header remote-header" hidden={!logoPreference.showLogo && active}>
        {logoPreference.showLogo ? <div className="phone-brand"><BrandMark /></div> : null}
        {active ? null : (
          <span className="remote-connection" data-state={remote.phase}>
            {connectionLabel(remote.phase)}
          </span>
        )}
      </header>

      <main className="phone-main" id="main" aria-label={showSettings ? "Settings" : page.name} ref={scrollerRef} {...navigation.pagerProps}>
        <div className="phone-page-heading" hidden={!showSettings && !displayPreference.showPageLabels}>
          <h1>{showSettings ? "Settings" : page.name}</h1>
        </div>

        {!showSettings && page.sections.map((section) => {
          const resolved = resolveSectionTheme(deck, section, externalThemes, remote.themeSettings);
          const sectionTheme = sectionAppearance(deck, section).customTheme;
          const awaitingTheme = sectionTheme ? pendingThemeKeys.has(referenceKey(sectionTheme)) : false;
          return (
          <section
            key={section.id} className="phone-section" data-phone-section={section.id}
            data-theme={section.theme} data-appearance={resolved.appearance}
            data-custom-theme={resolved.custom ? "true" : undefined}
            data-custom-motif={section.customTheme ? resolved.motif ?? undefined : undefined}
            style={{ ...sectionStyle(section), ...resolved.style }}
            aria-labelledby={`remote-section-${section.id}`}
            data-phone-edge-to-edge={fullWidthBackgrounds ? "true" : undefined}
          >
            <h2 id={`remote-section-${section.id}`} className="section-heading" data-labels-hidden={!displayPreference.showSectionLabels || undefined}>{section.name}</h2>
            {resolved.missing && catalogEnabled && !awaitingTheme ? <p className="theme-recovery" role="alert">Installed theme unavailable; this section uses its built-in base.</p> : null}
            <StyledControlSurface theme={resolved} title={`${section.name} themed controls`} accent={section.accent ?? deck.accent}
              edgeToEdge={fullWidthBackgrounds}>
            <div className="phone-grid">
              {section.controls.map((control) => (
                <ControlTile
                  key={control.id}
                  control={control}
                  plugins={remote.plugins}
                  onRefresh={control.presentation === "value" ? () => remote.refreshValue(control.id) : undefined}
                  variant="phone"
                  appearance={resolved.appearance}
                  presentationProfile={resolved.surface?.presentation}
                  semantics="remote"
                  disabled={controlsDisabled && !(active && remote.busyControlId === control.id && ["slider", "dial"].includes(effectivePresentation(control, remote.plugins)))}
                  transientDisabled={transientCommand && remote.busyControlId !== control.id}
                  volume={targets[control.id] ?? controlVolume(control)}
                  pressed={false}
                  busy={remote.busyControlId === control.id}
                  onPrimary={() => remote.press(control)}
                  onVolumeChange={(value) =>
                    setTargets((current) => ({ ...current, [control.id]: value }))
                  }
                  onVolumeCommit={(value) => remote.commitVolume(control, value)}
                />
              ))}
            </div>
            </StyledControlSurface>
          </section>
          );
        })}

        {!showSettings && pageControls(page).length === 0 ? (
          <p className="empty-note">This page has no controls yet.</p>
        ) : null}

        {latestActivity && (latestActivity.state === "failed" || latestActivity.state === "not_applied") ? (
          <p className="remote-error" role="status">
            {latestActivity.label}: {stateLabel(latestActivity.state)} — {latestActivity.message}
          </p>
        ) : null}

        {remote.warning ? (
          <p className="remote-warning" data-kind="unknown" role="status" aria-live="polite">
            {remote.warning}
          </p>
        ) : null}

        {themeError ? (
          <p className="remote-warning" data-kind="theme" role="status" aria-live="polite">
            {themeError}
            {catalog.error && catalogEnabled ? (
              <button
                type="button"
                className="button secondary small"
                disabled={catalog.pending}
                onClick={catalog.retry}
              >
                Retry theme resources
              </button>
            ) : null}
          </p>
        ) : null}

        {remote.phase === "disconnected" ? (
          <>
            <p className="remote-warning" data-kind="connection">
              Controls are disabled until the desktop connection returns.
            </p>
            <button type="button" className="button secondary" onClick={() => remote.disconnect()}>
              Disconnect this phone
            </button>
            <p className="remote-status">
              Disconnecting affects only this phone. The desktop keeps its approval until you revoke it there.
            </p>
          </>
        ) : null}

        {showSettings ? (
          <section className="settings-card" aria-labelledby="phone-updates-heading">
            <h2 id="phone-updates-heading" className="settings-heading">
              App updates
              <HelpTooltip label="About app updates">
                Updates the phone interface from this desktop. It does not update the desktop app.
              </HelpTooltip>
            </h2>
            <div className="remote-command-row">
              <button
                type="button"
                className="button secondary small"
                disabled={updateActivity !== "idle"}
                onClick={() => void checkUpdate()}
              >
                {updateActivity === "checking" ? "Checking…" : "Check for updates"}
              </button>
            </div>
            {updateCheck?.status === "ready" ? (
              <>
                <p className="remote-status" role="status" aria-live="polite">A new phone interface is ready.</p>
                {reloadBlockedReason ? (
                  <p className="remote-warning" role="status">{reloadBlockedReason}</p>
                ) : null}
                <div className="remote-command-row">
                  <button
                    type="button"
                    className="button primary small"
                    disabled={updateActivity !== "idle" || Boolean(reloadBlockedReason)}
                    onClick={() => void reloadForUpdate()}
                  >
                    {updateActivity === "applying" ? "Reloading…" : "Reload"}
                  </button>
                </div>
              </>
            ) : null}
            {updateCheck?.status === "current" ? (
              <p className="remote-status" role="status">Up to date with this desktop.</p>
            ) : null}
            {updateCheck?.status === "failed" ? (
              <p className="remote-error" role="alert">{updateCheck.message}</p>
            ) : null}
            {updateCheck?.status === "unavailable" || updateCheck?.status === "unsupported" ? (
              <p className="remote-warning" role="status">{updateCheck.message}</p>
            ) : null}
          </section>
        ) : null}

        {showSettings ? (
          <PhoneDisplaySettings
            logo={logoPreference}
            display={displayPreference}
            onLogoChange={(showLogo) => {
              const saved = savePhoneLogo(getStorage(), showLogo);
              setLogoPreference({ showLogo, error: saved ? null : "The logo preference was not saved. It only applies for this session." });
            }}
            onDisplayChange={updateDisplay}
          />
        ) : null}

        {showSettings ? (
          <section className="settings-card" aria-labelledby="phone-activity-heading">
            <h2 id="phone-activity-heading">Activity</h2>
            {remote.activity.length > 0 ? (
              <ol className="remote-activity-list">
                {remote.activity.map((entry) => (
                  <li key={entry.id} data-state={entry.state}>
                    <span className="remote-activity-label">{entry.label}</span>
                    <span className="remote-activity-state">{stateLabel(entry.state)}</span>
                    <span className="remote-activity-message">{entry.message}</span>
                  </li>
                ))}
              </ol>
            ) : <p className="empty-note">No activity yet.</p>}
          </section>
        ) : null}
      </main>

      <PhoneNavigationIndicators
        pages={[...deck.pages, { id: SETTINGS_PAGE_ID, name: "Settings" }]}
        pageId={showSettings ? SETTINGS_PAGE_ID : page.id}
        onPageSelect={selectPage}
        sections={showSettings ? [] : page.sections}
        sectionIndex={navigation.sectionIndex}
        onSectionSelect={navigation.goToSection}
        scrollerRef={scrollerRef}
      />
      <footer className="phone-footer">
        <PhoneSectionNav
          count={showSettings ? 0 : page.sections.length}
          index={navigation.sectionIndex}
          onSelect={navigation.goToSection}
          announcement={navigation.announcement}
        />
        <nav className="phone-pages" aria-label="Deck pages">
          {deck.pages.map((item) => (
            <button
              key={item.id}
              type="button"
              className="phone-page-tab"
              onClick={() => selectPage(item.id)}
              aria-current={!showSettings && item.id === page.id ? "page" : undefined}
            >
              {item.name}
            </button>
          ))}
          <button
            type="button"
            className="phone-page-tab"
            onClick={() => selectPage(SETTINGS_PAGE_ID)}
            aria-current={showSettings ? "page" : undefined}
          >
            Settings
          </button>
        </nav>
      </footer>
    </div>
    );
  };

  return (
    <>
      {renderSurface()}
      {!pairing && namePreference.error ? <p className="remote-error" role="alert">{namePreference.error}</p> : null}
      <UpdateBanner disabledReason={bannerBlockedReason} />
    </>
  );
}
