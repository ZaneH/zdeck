import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, PanelRightClose, PanelRightOpen, Plus, Redo2, Settings, Smartphone, Undo2 } from "lucide-react";
import { ACCENTS } from "./lib/types";
import type {
  Accent,
  ActionKind,
  Control,
  ControlPatch,
  ControlOptions,
  Deck,
  Theme,
} from "./lib/types";
import { clampVolume, controlVolume } from "./lib/actions";
import {
  MAX_CONTROLS_PER_PAGE,
  activePage,
  addControl,
  addPage,
  duplicateControl,
  findControl,
  findPage,
  moveControl,
  pageControls,
  movePage,
  removeControl,
  removePage,
  renamePage,
  setAccent,
  setActivePage,
  setCustomTheme,
  setTheme,
  updateControl,
} from "./lib/deck";
import {
  getStorage,
  loadDeck,
  saveDeck,
  STORAGE_KEY,
  setupDismissed,
  dismissSetup,
  loadSidebar,
  saveSidebar,
} from "./lib/persistence";
import type { LoadStatus } from "./lib/persistence";
import { nativeAvailable } from "./lib/native";
import {
  nativeDeckLoad,
  nativeDeckSave,
  NATIVE_DECK_FILE_NAME,
  toDeckError,
} from "./lib/nativeDeck";
import type { DeckError } from "./lib/nativeDeck";
import { DeckSync } from "./lib/deckSync";
import type { DeckSyncStatus } from "./lib/deckSync";
import {
  canRedo,
  canUndo,
  createDeckHistory,
  deckHistoryShortcut,
  recordDeckChange,
  redoDeck,
  sameDeck,
  undoDeck,
} from "./lib/deckHistory";
import type { DeckHistory } from "./lib/deckHistory";
import { reconcileControlSelection, reconcileSectionSelection } from "./lib/deckSelection";
import { applyTheme } from "./lib/theme";
import { useObsConsole } from "./lib/useObsConsole";
import { useSystemConsole } from "./lib/useSystemConsole";
import { useDesktopActions } from "./lib/useDesktopActions";
import { usePluginConsole } from "./lib/usePluginConsole";
import { enabledPluginManifests } from "./lib/plugin";
import { PluginSettingsCard } from "./components/PluginSettingsCard";
import { PluginArchiveInstaller } from "./components/PluginArchiveInstaller";
import { ActionLibrary } from "./components/ActionLibrary";
import { BrandMark } from "./components/BrandMark";
import { effectivePresentation } from "./lib/presentations";
import { ControlTile } from "./components/ControlTile";
import { registerThemeSurfaceKeyHandler } from "./lib/themeSurfaceEvents";
import { Inspector } from "./components/Inspector";
import { WorkflowEditor } from "./components/WorkflowEditor";
import { ObsSettingsCard } from "./components/ObsSettingsCard";
import { PageList } from "./components/PageList";
import { SectionList } from "./components/SectionList";
import { Dropdown } from "./components/Dropdown";
import { PhoneDeck } from "./components/PhoneDeck";
import { RemoteSettingsCard } from "./components/RemoteSettingsCard";
import { useRestoreRemoteService } from "./lib/useRestoreRemoteService";
import { UpdateBanner } from "./components/UpdateBanner";
import { SetupGuide } from "./components/SetupGuide";
import { DesktopTrayNotice } from "./components/DesktopTrayNotice";
import { DesktopPreferencesCard } from "./components/DesktopPreferencesCard";
import { HelpTooltip } from "./components/HelpTooltip";
import { DeckTrash } from "./components/DeckTrash";
import { deriveTrash, restoreTrashEntry } from "./lib/trash";
import type { TrashEntry } from "./lib/trash";

import { SettingsSections } from "./components/SettingsSections";
import { StatusFooter } from "./components/StatusFooter";
import { loadVolumes, saveVolumes } from "./lib/volumePreferences";
import { loadFooter, saveFooter } from "./lib/footerPreferences";
import { loadAppearance, saveAppearance, loadSubwayAppearance, saveSubwayAppearance, resolveSubwayAppearance, publishSubwayAppearance, type AppAppearance, type SubwayAppearance } from "./lib/appearancePreferences";
import type { FooterPreferences } from "./lib/footerPreferences";
import { useServiceStatus } from "./lib/useServiceStatus";
import { useWorkflowActivity } from "./lib/useWorkflowActivity";
import {
  addSection,
  duplicateSection,
  moveSection,
  pageArrowDelta,
  removeSection,
  renameSection,
  sectionNameError,
  setSectionAccent,
  setSectionCustomTheme,
  setSectionTheme,
} from "./lib/sections";
import {
  isThemeInUse,
  nativeThemeAdapter,
  referenceKey,
  resolveDeckTheme,
  resolveSectionTheme,
  useInstalledThemes,
} from "./lib/customThemes";
import { useThemeLink } from "./lib/useThemeLink";
import type { RuntimeTheme } from "./lib/customThemes";
import type { CustomThemeReference } from "./lib/themePackage";
import { ThemesSettingsCard } from "./components/ThemesSettingsCard";

type Route = "editor" | "settings" | "phone";

function parseRoute(): Route {
  if (window.location.hash === "#/phone") return "phone";
  if (window.location.hash === "#/settings" || window.location.hash.startsWith("#/settings/")) return "settings";
  return "editor";
}

/** Full-window loading and recovery screen for the native deck store. */
function NativeGate({
  error,
  onRetry,
}: {
  error: DeckError | null;
  onRetry: () => void;
}) {
  return (
    <div className="app-shell">
      <main className="settings-view" id="main">
        <div className="settings-header">
          <h1>{error ? "The deck file needs attention" : "Loading the desktop deck…"}</h1>
          {error ? (
            <>
              <p>{error.message}</p>
              <p className="muted">
                The existing file was not changed and nothing was overwritten.
                {error.kind === "conflict"
                  ? " Another writer changed the deck after this window loaded."
                  : " Fix or move the file, then reload."}
              </p>
              <p className="muted">
                Native file: <code>{NATIVE_DECK_FILE_NAME}</code> in the desktop
                app's app-data directory.
              </p>
              <button
                type="button"
                className="button secondary"
                onClick={onRetry}
              >
                Reload deck
              </button>
            </>
          ) : (
            <p>
              Reading the authoritative deck file before enabling edits.
            </p>
          )}
        </div>
      </main>
    </div>
  );
}

const BUILTIN_THEME_OPTIONS = [
  { value: "builtin:dark", label: "Dark" },
  { value: "builtin:light", label: "Light" },
  { value: "builtin:glass", label: "Glass" },
  { value: "builtin:terminal", label: "Wasteland Terminal" },
  { value: "builtin:macintosh", label: "Classic Macintosh" },
  { value: "builtin:subway", label: "Subway" },
];

export default function App() {
  const nativeMode = nativeAvailable();
  const themeAdapter = useMemo(() => nativeThemeAdapter(), []);
  const themeCatalog = useInstalledThemes(themeAdapter, nativeMode);
  const themeLink = useThemeLink(nativeMode);
  const serviceRestore = useRestoreRemoteService();
  const [initial] = useState(() => loadDeck(getStorage()));
  const [route, setRoute] = useState<Route>(() => parseRoute());
  const themeLinkTarget = `${themeLink.view.review?.reviewId ?? ""}|${themeLink.view.error ?? ""}`;
  useEffect(() => {
    if (themeLinkTarget === "|") return;
    if (window.location.hash !== "#/settings/themes") window.location.hash = "#/settings/themes";
  }, [themeLinkTarget]);
  const [sidebar, setSidebar] = useState(() => loadSidebar(getStorage()));
  const [footer, setFooter] = useState(() => loadFooter(getStorage()));
  const [appearance, setAppearance] = useState(() => loadAppearance(getStorage(), initial.deck.theme === "light" ? "light" : "dark"));
  const [subwayAppearance, setSubwayAppearance] = useState(() => loadSubwayAppearance(getStorage()));
  const [subwaySyncError, setSubwaySyncError] = useState<string | null>(null);
  const subwayTone = resolveSubwayAppearance(subwayAppearance.value, appearance.value);
  const changeSubwayAppearance = (value: SubwayAppearance) => {
    const saved = saveSubwayAppearance(getStorage(), value);
    setSubwayAppearance({ value, error: saved ? null : "Subway appearance was not saved. This choice may not survive a restart." });
  };
  useEffect(() => {
    if (!nativeMode) return;
    let cancelled = false;
    void publishSubwayAppearance(subwayTone).then((warning) => {
      if (!cancelled) setSubwaySyncError(warning);
    }, () => {
      if (!cancelled) setSubwaySyncError("Phone appearance could not be synchronized or saved. Reapply Subway appearance to retry.");
    });
    return () => { cancelled = true; };
  }, [nativeMode, subwayTone, subwayAppearance]);
  const subwayError = [subwayAppearance.error, subwaySyncError].filter(Boolean).join(" ");
  const changeAppearance = (value: AppAppearance) => {
    const saved = saveAppearance(getStorage(), value);
    setAppearance({ value, error: saved ? null : "App appearance was not saved. This choice may not survive a restart." });
  };
  const service = useServiceStatus(nativeMode && route !== "phone");
  const workflowActivity = useWorkflowActivity(nativeMode && route !== "phone");
  const changeFooter = (key: keyof FooterPreferences, enabled: boolean) => {
    const value = { ...footer.value, [key]: enabled };
    const saved = saveFooter(getStorage(), value);
    setFooter({ value, error: saved ? null : "Toolbar preferences were not saved. This choice may not survive a restart." });
  };
  const toggleSidebar = () => {
    const collapsed = !sidebar.collapsed;
    const saved = saveSidebar(getStorage(), collapsed);
    setSidebar({ collapsed, error: saved ? null : "Sidebar preference was not saved. Storage is unavailable or full; this choice may not survive a restart." });
  };
  const [deck, setDeck] = useState<Deck>(initial.deck);
  const deckTheme = resolveDeckTheme(deck, themeCatalog.themes, subwayTone);
  const [trash, setTrash] = useState<TrashEntry[]>(initial.trash);
  const [loadStatus, setLoadStatus] = useState<LoadStatus>(initial.status);
  const [saveError, setSaveError] = useState(initial.status === "unavailable");
  const [selectedControlId, setSelectedControlId] = useState<string | null>(
    () => pageControls(activePage(initial.deck))[0]?.id ?? null,
  );
  // Transient editor focus; never persisted. Reconciles with page and control selection.
  const [selectedSectionId, setSelectedSectionId] = useState<string | null>(
    () => activePage(initial.deck).sections[0]?.id ?? null,
  );
  const actionDialog = useRef<HTMLDialogElement>(null);
  const [setupOpen, setSetupOpen] = useState(!nativeMode && initial.status === "empty" && !setupDismissed(getStorage()));
  const [initialVolumes] = useState(() => loadVolumes(getStorage()));
  const [previewVolumes, setPreviewVolumes] = useState(initialVolumes.value);
  const [volumeError, setVolumeError] = useState(initialVolumes.error);
  const [previewNotice, setPreviewNotice] = useState<string | null>(null);
  const [pressedId, setPressedId] = useState<string | null>(null);
  const [nativeLoading, setNativeLoading] = useState(nativeMode);
  const [nativeBlocked, setNativeBlocked] = useState<DeckError | null>(null);
  const [nativeSave, setNativeSave] = useState<DeckSyncStatus>({ phase: "idle" });
  const [reloadToken, setReloadToken] = useState(0);
  const syncRef = useRef<DeckSync | null>(null);
  const pressTimer = useRef<number | null>(null);
  const deckRef = useRef(deck);
  deckRef.current = deck;
  const trashRef = useRef(trash);
  trashRef.current = trash;
  const historyRef = useRef<DeckHistory>(createDeckHistory());
  const [, setHistoryVersion] = useState(0);
  const selectedControlRef = useRef(selectedControlId);
  selectedControlRef.current = selectedControlId;
  const selectedSectionRef = useRef(selectedSectionId);
  selectedSectionRef.current = selectedSectionId;
  const obs = useObsConsole();
  const system = useSystemConsole();
  const plugin = usePluginConsole();
  const desktop = useDesktopActions({ native: nativeMode, deck, plugins: plugin.snapshots,
    editor: route === "editor" && !setupOpen && !nativeLoading && !nativeBlocked,
    savedRevision: nativeSave.phase === "saved" ? nativeSave.revision : null,
  });

  const handleNativeStatus = useCallback((status: DeckSyncStatus) => {
    setNativeSave(status);
    if (status.phase === "conflict") setNativeBlocked(status.error);
  }, []);

  const updateHistory = useCallback((next: DeckHistory) => {
    historyRef.current = next;
    setHistoryVersion((version) => version + 1);
  }, []);

  const resetHistory = useCallback(() => {
    updateHistory(createDeckHistory());
  }, [updateHistory]);

  const applyDeck = useCallback(
    (next: Deck, nextTrash: TrashEntry[]) => {
      deckRef.current = next;
      trashRef.current = nextTrash;
      desktop.invalidate();
      setDeck(next);
      setTrash(nextTrash);
      if (nativeMode) {
        syncRef.current?.update(next, nextTrash);
        return;
      }
      const saved = saveDeck(getStorage(), next, nextTrash);
      setSaveError(!saved);
      if (saved) setLoadStatus("loaded");
    },
    [nativeMode, desktop.invalidate],
  );

  const commitDeck = useCallback(
    (next: Deck, record = true) => {
      const current = deckRef.current;
      if (sameDeck(current, next)) return;
      if (record) updateHistory(recordDeckChange(historyRef.current, current, next));
      applyDeck(next, deriveTrash(current, next, trashRef.current));
    },
    [applyDeck, updateHistory],
  );

  const reconcileSelection = useCallback((previous: Deck, next: Deck) => {
    const controlId = reconcileControlSelection(previous, next, selectedControlRef.current);
    const sectionId = reconcileSectionSelection(previous, next, selectedSectionRef.current);
    selectedControlRef.current = controlId;
    selectedSectionRef.current = sectionId;
    setSelectedControlId(controlId);
    setSelectedSectionId(sectionId);
  }, []);

  const undo = useCallback(() => {
    if (desktop.inflight || desktop.pending) return;
    const previous = deckRef.current;
    const result = undoDeck(historyRef.current, previous);
    if (!result) return;
    setPreviewNotice(null);
    reconcileSelection(previous, result.deck);
    updateHistory(result.history);
    applyDeck(result.deck, deriveTrash(previous, result.deck, trashRef.current));
  }, [applyDeck, desktop.inflight, desktop.pending, reconcileSelection, updateHistory]);

  const redo = useCallback(() => {
    if (desktop.inflight || desktop.pending) return;
    const previous = deckRef.current;
    const result = redoDeck(historyRef.current, previous);
    if (!result) return;
    setPreviewNotice(null);
    reconcileSelection(previous, result.deck);
    updateHistory(result.history);
    applyDeck(result.deck, deriveTrash(previous, result.deck, trashRef.current));
  }, [applyDeck, desktop.inflight, desktop.pending, reconcileSelection, updateHistory]);

  // Native: load the authoritative deck before enabling edits. A missing file
  // is initialized once from the browser-local deck (if any) or the default,
  // through an explicit revision-0 compare-and-swap.
  useEffect(() => {
    if (!nativeMode) return;
    let cancelled = false;
    setNativeLoading(true);
    setNativeBlocked(null);
    setNativeSave({ phase: "idle" });
    syncRef.current = null;
    resetHistory();

    void (async () => {
      try {
        const snapshot = await nativeDeckLoad();
        if (cancelled) return;
        const sync = new DeckSync(
          { load: nativeDeckLoad, save: nativeDeckSave },
          handleNativeStatus,
          snapshot.revision,
        );
        syncRef.current = sync;
        setLoadStatus("loaded");
        if (snapshot.exists) {
          setNativeSave({ phase: "saved", revision: snapshot.revision });
          setSetupOpen(false);
          deckRef.current = snapshot.deck;
          trashRef.current = snapshot.trash;
          setDeck(snapshot.deck);
          setTrash(snapshot.trash);
        } else {
          const browser = loadDeck(getStorage());
          const initialDeck =
            browser.status === "loaded" ? browser.deck : snapshot.deck;
          const initialTrash = browser.status === "loaded" ? browser.trash : [];
          deckRef.current = initialDeck;
          trashRef.current = initialTrash;
          setDeck(initialDeck);
          setTrash(initialTrash);
          setSetupOpen(browser.status !== "loaded" && !setupDismissed(getStorage()));
          sync.update(initialDeck, initialTrash);
        }
        setNativeLoading(false);
      } catch (value) {
        if (cancelled) return;
        setNativeLoading(false);
        setNativeBlocked(toDeckError(value));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [nativeMode, handleNativeStatus, reloadToken, resetHistory]);

  const reloadNativeDeck = useCallback(() => {
    setReloadToken((token) => token + 1);
  }, []);

  useEffect(() => {
    const onHash = () => setRoute(parseRoute());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    if (nativeMode) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY && event.key !== null) return;
      const result = loadDeck(getStorage());
      deckRef.current = result.deck;
      trashRef.current = result.trash;
      setDeck(result.deck);
      setTrash(result.trash);
      setLoadStatus(result.status);
      setSaveError(result.status === "unavailable");
      resetHistory();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [nativeMode, resetHistory]);

  useEffect(() => {
    applyTheme(appearance.value, deck.accent);
  }, [appearance.value, deck.accent]);

  useEffect(
    () => () => {
      if (pressTimer.current !== null) window.clearTimeout(pressTimer.current);
    },
    [],
  );

  const page = activePage(deck);
  const transientCommand = desktop.inflight && !desktop.pending;
  const selectedControl = selectedControlId
    ? findControl(deck, page.id, selectedControlId) ?? null
    : null;

  useEffect(() => {
    if (selectedControlId && !findControl(deck, page.id, selectedControlId)) {
      setSelectedControlId(null);
    }
  }, [deck, page.id, selectedControlId]);

  useEffect(() => {
    if (selectedSectionId && page.sections.some((section) => section.id === selectedSectionId)) return;
    setSelectedSectionId(page.sections[0]?.id ?? null);
  }, [page, selectedSectionId]);

  const previewControl = (control: Control) => {
    setPressedId(control.id);
    setPreviewNotice(`Preview only: ${control.label} pressed. No desktop action was sent.`);
    if (pressTimer.current !== null) window.clearTimeout(pressTimer.current);
    pressTimer.current = window.setTimeout(() => setPressedId(null), 700);
  };

  const rememberVolume = (control: Control, value: number) => {
    const next = { ...previewVolumes, [control.id]: clampVolume(value) };
    setPreviewVolumes(next);
    setVolumeError(saveVolumes(getStorage(), next) ? null : "Volume preferences were not saved. This value may not survive a restart.");
  };

  const previewVolume = (control: Control, value: number) => {
    const next = clampVolume(value);
    rememberVolume(control, next);
    setPreviewNotice(`Preview only: volume ${next}%. No desktop action was sent.`);
  };

  const openActionPicker = () => {
    actionDialog.current?.showModal();
    actionDialog.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
  };

  const handleAddControl = (kind: ActionKind, options?: ControlOptions) => {
    const result = addControl(deck, page.id, kind, options, selectedSectionId ?? undefined);
    if (!result) {
      setPreviewNotice("Control limit reached on this page.");
      return;
    }
    commitDeck(result.deck);
    setSelectedControlId(result.control.id);
    setPreviewNotice(`Added ${result.control.label}. Local preview only.`);
  };

  const closeSetup = () => {
    dismissSetup(getStorage());
    setSetupOpen(false);
    window.requestAnimationFrame(() => document.getElementById("page-title")?.focus());
  };

  const finishSetup = (control: Control) => {
    const result = addControl(deck, page.id, control.action, control, selectedSectionId ?? undefined);
    if (!result) return false;
    commitDeck(result.deck);
    setSelectedControlId(result.control.id);
    setPreviewNotice(`Added ${result.control.label}. No desktop action was sent.`);
    closeSetup();
    return true;
  };

  const handlePatchControl = (patch: ControlPatch) => {
    if (!selectedControl) return;
    commitDeck(updateControl(deck, page.id, selectedControl.id, patch));
  };

  const handleRemoveControl = () => {
    if (!selectedControl) return;
    commitDeck(removeControl(deck, page.id, selectedControl.id));
    setSelectedControlId(null);
    setPreviewNotice("Control moved to Trash. Local preview only.");
  };

  const handleDuplicateControl = (controlId: string) => {
    if (desktop.live || desktop.inflight || desktop.pending) return;
    const section = page.sections.find((item) => item.controls.some((control) => control.id === controlId));
    const result = duplicateControl(deck, page.id, controlId);
    if (!result) {
      setPreviewNotice(`“${page.name}” already has ${MAX_CONTROLS_PER_PAGE} controls. Remove one before duplicating.`);
      return;
    }
    commitDeck(result.deck);
    setSelectedSectionId(section?.id ?? selectedSectionId);
    setSelectedControlId(result.control.id);
    setPreviewNotice(null);
  };

  const handleRestoreTrash = (entry: TrashEntry): string | null => {
    if (desktop.live || desktop.inflight || desktop.pending) {
      return "Finish the current action before restoring.";
    }
    const result = restoreTrashEntry(deckRef.current, entry);
    if ("error" in result) return result.error;
    commitDeck(result.deck);
    setPreviewNotice(`Restored ${entry.kind === "control" ? entry.control.label : entry.section.name}.`);
    return null;
  };

  const handleMoveControl = (controlId: string, targetIndex: number) => {
    if (desktop.live || desktop.inflight || desktop.pending) return;
    const section = page.sections.find((item) => item.controls.some((control) => control.id === controlId));
    const index = section?.controls.findIndex((control) => control.id === controlId) ?? -1;
    const next = moveControl(deck, page.id, controlId, targetIndex - index);
    if (next === deck) return;
    commitDeck(next);
    setPreviewNotice(null);
  };

  const handleSelectPage = (pageId: string) => {
    setSelectedSectionId(findPage(deck, pageId)?.sections[0]?.id ?? null);
    // Navigation is saved but not an edit; keep the redo branch when switching pages.
    commitDeck(setActivePage(deck, pageId), false);
    setSelectedControlId(null);
    setPreviewNotice(null);
  };

  const handleAddPage = () => {
    const result = addPage(deck);
    if (!result) {
      setPreviewNotice("Page limit reached (12).");
      return;
    }
    commitDeck(result.deck);
    setSelectedControlId(null);
    setSelectedSectionId(result.page.sections[0]?.id ?? null);
    setPreviewNotice(`Added ${result.page.name}. Local preview only.`);
  };

  const handleRenamePage = (pageId: string, name: string) => {
    commitDeck(renamePage(deck, pageId, name));
  };

  const handleRemovePage = (pageId: string) => {
    const target = findPage(deck, pageId);
    if (!target) return;
    if (deck.pages.length <= 1) {
      setPreviewNotice("A deck needs at least one page.");
      return;
    }
    if (!window.confirm(`Remove page “${target.name}” and its controls?`)) return;
    commitDeck(removePage(deck, pageId));
    setSelectedControlId(null);
    setPreviewNotice("Page removed. Local preview only.");
  };

  const handleMovePage = (pageId: string, delta: number) => {
    commitDeck(movePage(deck, pageId, delta));
  };

  const handleTheme = (theme: Theme) => commitDeck(setTheme(deck, theme));
  const handleThemeChoice = (value: string) => {
    if (value.startsWith("builtin:")) {
      handleTheme(value.slice("builtin:".length) as Theme);
      return;
    }
    const selected = themeCatalog.themes.find((theme) =>
      `custom:${referenceKey(theme.reference)}` === value);
    if (selected) commitDeck(setCustomTheme(deck, selected.reference, selected.package.appearance.base));
  };
  const handleUseDeckTheme = (theme: RuntimeTheme) =>
    commitDeck(setCustomTheme(deck, theme.reference, theme.package.appearance.base));
  const handleAccent = (accent: Accent) => commitDeck(setAccent(deck, accent));

  const handleAddSection = (afterSectionId: string | null) => {
    if (desktop.live || desktop.inflight || desktop.pending) return;
    const result = addSection(deck, page.id, afterSectionId);
    if (!result) {
      setPreviewNotice("Could not add a section.");
      return;
    }
    commitDeck(result.deck);
    setSelectedSectionId(result.section.id);
  };

  const handleDuplicateSection = (sectionId: string) => {
    if (desktop.live || desktop.inflight || desktop.pending) return;
    const source = page.sections.find((section) => section.id === sectionId);
    const result = duplicateSection(deck, page.id, sectionId);
    if (!result) {
      setPreviewNotice(source
        ? `“${page.name}” does not have room for ${source.controls.length} more controls (${MAX_CONTROLS_PER_PAGE} max). Remove some first.`
        : "Could not duplicate this section.");
      return;
    }
    commitDeck(result.deck);
    setSelectedSectionId(result.section.id);
    setSelectedControlId(null);
    setPreviewNotice(null);
  };

  const handleRenameSection = (sectionId: string, name: string) => {
    if (desktop.live || desktop.inflight || desktop.pending || sectionNameError(name)) return;
    commitDeck(renameSection(deck, page.id, sectionId, name));
  };

  const handleRemoveSection = (sectionId: string) => {
    if (desktop.live || desktop.inflight || desktop.pending) return;
    if (page.sections.length <= 1) {
      setPreviewNotice("A page needs at least one section.");
      return;
    }
    const next = removeSection(deck, page.id, sectionId);
    if (next === deck) return;
    commitDeck(next);
    if (selectedSectionId === sectionId) setSelectedSectionId(null);
  };

  const handleMoveSection = (sectionId: string, delta: number) => {
    if (desktop.live || desktop.inflight || desktop.pending) return;
    commitDeck(moveSection(deck, page.id, sectionId, delta));
  };

  const handleSectionTheme = (sectionId: string, theme: Theme | null) => {
    if (desktop.live || desktop.inflight || desktop.pending) return;
    commitDeck(setSectionTheme(deck, page.id, sectionId, theme));
  };

  const handleSectionCustomTheme = (sectionId: string, reference: CustomThemeReference, base: Theme) => {
    if (desktop.live || desktop.inflight || desktop.pending) return;
    commitDeck(setSectionCustomTheme(deck, sectionId, reference, base));
  };

  const handleSectionAccent = (sectionId: string, accent: Accent | null) => {
    if (desktop.live || desktop.inflight || desktop.pending) return;
    commitDeck(setSectionAccent(deck, page.id, sectionId, accent));
  };

  useEffect(() => {
    if (route !== "editor" || setupOpen || nativeLoading || nativeBlocked) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector("dialog[open], [role='menu']")) return;
      const shortcut = deckHistoryShortcut(event);
      if (shortcut === "undo" && canUndo(historyRef.current)) {
        event.preventDefault();
        undo();
        return;
      }
      if (shortcut === "redo" && canRedo(historyRef.current)) {
        event.preventDefault();
        redo();
        return;
      }
      const delta = pageArrowDelta(event);
      if (!delta) return;
      const index = deck.pages.findIndex((item) => item.id === page.id);
      const target = deck.pages[index + delta];
      if (!target) return;
      event.preventDefault();
      handleSelectPage(target.id);
    };
    window.addEventListener("keydown", onKeyDown);
    const unregisterSurfaceKeys = registerThemeSurfaceKeyHandler(onKeyDown);
    return () => { window.removeEventListener("keydown", onKeyDown); unregisterSurfaceKeys(); };
  }, [route, setupOpen, nativeLoading, nativeBlocked, deck, undo, redo]);

  if (nativeMode && nativeLoading) return <NativeGate error={null} onRetry={reloadNativeDeck} />;
  if (nativeMode && nativeBlocked) return <NativeGate error={nativeBlocked} onRetry={reloadNativeDeck} />;

  if (route === "phone") {
    return (
      <PhoneDeck
        subwayTone={subwayTone}
        initialDeck={deck}
        plugins={plugin.snapshots}
        initialStatus={loadStatus}
        mode={nativeMode ? "native" : "browser"}
        installedThemes={themeCatalog.themes}
      />
    );
  }

  const nativeWriteError =
    nativeSave.phase === "error" || nativeSave.phase === "conflict"
      ? nativeSave.error
      : null;

  const storageAlert = nativeMode
    ? nativeWriteError?.message ?? null
    : saveError
      ? "Changes are not being saved. Local storage is unavailable or full."
      : loadStatus === "invalid"
        ? "Saved deck data was invalid; showing the sample deck. Your next change will replace it."
        : loadStatus === "unavailable"
          ? "Local storage is unavailable. This session is preview-only and changes will not persist."
          : null;

  const storageSummary = nativeMode
    ? nativeSave.phase === "saving"
      ? "Saving to the desktop deck file…"
      : nativeSave.phase === "saved"
        ? "Saved to the desktop deck file."
        : nativeSave.phase === "error" || nativeSave.phase === "conflict"
          ? nativeSave.error.message
          : "Loaded from the desktop deck file."
    : saveError
      ? "Saving failed. Local storage is unavailable or full."
      : loadStatus === "loaded"
        ? "Saved to this browser."
        : loadStatus === "empty"
          ? "No saved deck yet. The sample deck is shown."
          : loadStatus === "invalid"
            ? "Saved data was invalid. The sample deck is shown."
            : "Local storage is unavailable.";

  if (setupOpen && route === "editor") {
    return <><SetupGuide pageName={page.name} canAdd={pageControls(page).length < MAX_CONTROLS_PER_PAGE} storageAlert={storageAlert} onFinish={finishSetup} onDismiss={closeSetup} /><UpdateBanner /><PluginArchiveInstaller onInstalled={() => { window.location.hash = "#/settings/plugins"; void plugin.refreshCatalog(); }} /></>;
  }

  // A pending row for the same exact reference will resolve; do not call it missing yet.
  const pendingDeckTheme = deck.customTheme
    ? themeCatalog.rows.some((row) => row.status === "pending"
      && referenceKey(row.reference) === referenceKey(deck.customTheme!))
    : false;

  return (
    <div
      className="app-shell"
      data-build={import.meta.env.VITE_BUILD_MARKER || undefined}
      onClick={(event) => {
        const target = event.target as Node;
        if (route === "editor" && target.nodeType === 1 &&
          !(target as Element).closest(".control-tile, .inspector-dock, .sidebar-toggle, .status-footer, .history-actions, dialog")) setSelectedControlId(null);
      }}
    >
      <PluginArchiveInstaller onInstalled={() => { window.location.hash = "#/settings/plugins"; void plugin.refreshCatalog(); }} />
      <header className={`topbar${route === "settings" ? " settings-topbar" : ""}`}>
        <a className="brand" href="#/" aria-label="zDeck editor"><BrandMark /></a>
        {route === "editor" ? (
          <PageList
            deck={deck} activePageId={page.id} onSelect={handleSelectPage}
            onAdd={handleAddPage} onRename={handleRenamePage}
            onRemove={handleRemovePage} onMove={handleMovePage}
          />
        ) : <a className="back-link" href="#/"><ArrowLeft size={15} aria-hidden="true" /> Back to deck</a>}
        <div className="topbar-spacer" />
        {route === "editor" ? (
          <button type="button" className="button secondary add-control" disabled={pageControls(page).length >= MAX_CONTROLS_PER_PAGE} onClick={openActionPicker}>
            <Plus size={15} aria-hidden="true" /> Add control
          </button>
        ) : null}
        {route === "editor" ? (
          <div className="history-actions" role="group" aria-label="Deck history">
            <HelpTooltip label="Undo help" trigger={(descriptionId) => (
              <button type="button" className="icon-button" aria-label="Undo" aria-describedby={descriptionId}
                aria-keyshortcuts="Control+Z Meta+Z" disabled={!canUndo(historyRef.current) || desktop.inflight || !!desktop.pending}
                onClick={undo}>
                <Undo2 size={16} aria-hidden="true" />
              </button>
            )}>
              Undo change
            </HelpTooltip>
            <HelpTooltip label="Redo help" trigger={(descriptionId) => (
              <button type="button" className="icon-button" aria-label="Redo" aria-describedby={descriptionId}
                aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y" disabled={!canRedo(historyRef.current) || desktop.inflight || !!desktop.pending}
                onClick={redo}>
                <Redo2 size={16} aria-hidden="true" />
              </button>
            )}>
              Redo change
            </HelpTooltip>
            <DeckTrash
              entries={trash}
              disabled={desktop.live || desktop.inflight || !!desktop.pending}
              onRestore={handleRestoreTrash}
            />
          </div>
        ) : null}

        <a
          className="button secondary"
          href="#/phone"
          aria-label="Open phone preview"
          title="Open phone preview"
        >
          <Smartphone size={16} aria-hidden="true" />
          <span>Preview</span>
        </a>

        <a
          href={route === "settings" ? "#/" : "#/settings"}
          className="icon-button"
          aria-label={route === "settings" ? "Back to editor" : "Open settings"}
          title={route === "settings" ? "Back to editor" : "Settings"}
          aria-current={route === "settings" ? "page" : undefined}
        >
          <Settings size={17} aria-hidden="true" />
        </a>
        {route === "editor" ? <button type="button" className="icon-button sidebar-toggle"
          aria-label={sidebar.collapsed ? "Expand Inspector sidebar" : "Collapse Inspector sidebar"}
          aria-expanded={!sidebar.collapsed} aria-controls="inspector-sidebar" onClick={toggleSidebar}>
          {sidebar.collapsed ? <PanelRightOpen size={17} aria-hidden="true" /> : <PanelRightClose size={17} aria-hidden="true" />}
        </button> : null}
      </header>

      <div className="app-content">
      <DesktopTrayNotice />
      {route === "settings" ? (
        <main className="settings-view" id="main">
          <div className="settings-header">
            <h1>Settings</h1>
            <p>Phone connection, integrations, plugins, themes, and local preferences.</p>
          </div>

          <SettingsSections footer={<section className="settings-card" aria-labelledby="footer-heading">
            <h2 id="footer-heading">Toolbar</h2>
            {([["service", "Show local service status"], ["plugins", "Show loaded plugin count"], ["dividers", "Show subtle dividers"]] as const).map(([key, label]) => (
              <label key={key} className="desktop-close-choice">
                <input type="checkbox" checked={footer.value[key]} onChange={event => changeFooter(key, event.target.checked)} />
                <span>{label}</span>
              </label>
            ))}
          </section>} phone={(active) => <>
            {serviceRestore.error ? <p className="settings-error" role="alert">{serviceRestore.error}</p> : null}
            {serviceRestore.pending ? <p role="status">Checking local service…</p> : <RemoteSettingsCard active={active} onServiceAction={serviceRestore.clearError} />}
          </>} general={<>
          <DesktopPreferencesCard />
          <section className="settings-card">
            <h2>Appearance</h2>
            <div className="appearance-fields">
              <Dropdown
                label="App appearance"
                value={appearance.value}
                options={[{ value: "light", label: "Light" }, { value: "dark", label: "Dark" }]}
                onChange={(value) => changeAppearance(value as AppAppearance)}
              />
              <Dropdown
                label="Accent" value={deck.accent}
                options={ACCENTS.map((accent) => ({ value: accent.value, label: accent.name }))}
                onChange={(value) => handleAccent(value as Accent)}
              />
            </div>
            {appearance.error ? <p className="settings-error" role="alert">{appearance.error}</p> : null}
          </section>

          <section className="settings-card">
            <h2>Storage</h2>
            <p>{storageSummary}</p>
            <details className="storage-details">
              <summary className="disclosure">Storage details</summary>
            {nativeMode ? (
              <p className="muted">
                Saved as a versioned, validated JSON document in{" "}
                <code>{NATIVE_DECK_FILE_NAME}</code> under the desktop app's app-data
                directory. Edits are written atomically with a revision check. A missing
                file is initialized once from this browser's saved deck or the sample
                deck. An invalid or newer file is left unchanged and the app asks you to
                fix it instead of overwriting it.
              </p>
            ) : (
              <p className="muted">
                Saved as versioned JSON under <code>{STORAGE_KEY}</code> in this browser
                only. Valid version 1 and 2 decks are upgraded in memory and saved as version 3 on your next edit.
                Invalid, unknown-field or unsupported-version data is left unchanged until an explicit edit replaces it.
              </p>
            )}
            </details>
          </section>

          <details className="settings-card preview-scope">
            <summary className="disclosure">About this preview</summary>
            <p>
              Desktop tiles default to Editing. Turn on the toolbar power toggle to arm saved controls on this computer without a phone or phone service.
              Editing or leaving the editor disarms controls. The phone preview is always simulated. In the
              desktop Inspector, OBS scene switching runs natively while OBS is
              connected. Microphone mute, output volume, and system play/pause
              work on macOS, Windows, and Linux. Audio actions read their state
              back; macOS and Windows media keys report unknown outcomes because
              sending a key cannot confirm playback. No uncertain action is retried automatically.
            </p>
            <p>
              Desktop Settings can manage the private connection and approve phones.
              Paired phones can run saved controls through the private HTTPS service.
              Real-phone installation and Tailscale connectivity still need device testing.
            </p>
          </details>

          <section className="settings-card">
            <h2>Getting started</h2>
            <p>Build and rehearse another control without changing your existing ones.</p>
            <div><button type="button" className="button secondary" onClick={() => { setSetupOpen(true); window.location.hash = "#/"; }}>Replay setup</button></div>
          </section>

          <section className="settings-card">
            <h2>Installable web app</h2>
            <p>
              A web manifest and a production-only offline shell are included. Installation
              over HTTPS or localhost is available where the browser supports it.
              Network-device installation remains unverified.
            </p>
          </section>
          </>} themes={<>
            <section className="settings-card">
              <h2>Deck theme</h2>
              <div className="appearance-fields">
                <Dropdown
                  label="Deck theme"
                  value={deck.customTheme ? `custom:${referenceKey(deck.customTheme)}` : `builtin:${deck.theme}`}
                  options={[
                    ...BUILTIN_THEME_OPTIONS,
                    ...themeCatalog.themes.map((theme) => ({
                      value: `custom:${referenceKey(theme.reference)}`,
                      label: theme.package.name,
                      description: `${theme.package.version} · ${theme.package.author}`,
                    })),
                    ...(deck.customTheme && !deckTheme.custom ? [{
                      value: `custom:${referenceKey(deck.customTheme)}`,
                      label: `${deck.customTheme.id} ${deck.customTheme.version} (unavailable)`,
                      description: "Import the exact package below or choose a built-in theme.",
                      disabled: true,
                    }] : []),
                  ]}
                  onChange={handleThemeChoice}
                />
              </div>
            </section>
            <section className="settings-card">
              <h2>Theme settings</h2>
              <div className="appearance-fields">
                <Dropdown
                  label="Subway appearance"
                  value={subwayAppearance.value}
                  options={[{ value: "light", label: "Light" }, { value: "dark", label: "Dark" }, { value: "match", label: "Match zDeck" }]}
                  onChange={(value) => changeSubwayAppearance(value as SubwayAppearance)}
                />
              </div>
              {subwayError ? <p className="settings-error" role="alert">{subwayError}</p> : null}
            </section>
            <ThemesSettingsCard
              adapter={themeAdapter}
              themes={themeCatalog.themes}
              catalogRows={themeCatalog.rows}
              loading={themeCatalog.loading}
              loadError={themeCatalog.error}
              onRefresh={themeCatalog.refresh}
              onUseTheme={handleUseDeckTheme}
              isInUse={(reference) => isThemeInUse(deck, reference)}
              link={themeLink.view}
              onLinkDismiss={themeLink.dismiss}
              onLinkRetry={themeLink.retry}
            />
          </>} integrations={<ObsSettingsCard obs={obs} />} plugins={<PluginSettingsCard plugin={plugin} />} />
        </main>
      ) : (
        <main className={`workspace${sidebar.collapsed ? " sidebar-collapsed" : ""}`} id="main">
          <section className="canvas-panel" aria-labelledby="page-title">
            <h1 id="page-title" className="sr-only" tabIndex={-1}>{page.name}</h1>
            {serviceRestore.error ? <p className="settings-error" role="alert">{serviceRestore.error} <a className="button secondary small" href="#/settings/phone">Review service settings</a></p> : null}
            {storageAlert ? (
              <p className="storage-alert" role="status">
                {storageAlert}
              </p>
            ) : null}

            {deck.customTheme && deckTheme.missing && !pendingDeckTheme ? (
              <p className="storage-alert" role="alert">
                This deck uses the installed theme {deck.customTheme.id} {deck.customTheme.version}, which is not available.{" "}
                <a href="#/settings/themes">Import the exact package</a> or{" "}
                <button type="button" className="button secondary small" onClick={() => handleTheme(deck.theme)}>
                  use a built-in theme
                </button>.
              </p>
            ) : null}

            {sidebar.error ? <p className="storage-alert" role="alert">{sidebar.error}</p> : null}
            <SectionList
              deck={deck} page={page} selectedSectionId={selectedSectionId}
              disabled={desktop.live || desktop.inflight || !!desktop.pending}
              onSelect={setSelectedSectionId} onAdd={handleAddSection}
              onRename={handleRenameSection} onDuplicate={handleDuplicateSection}
              onRemove={handleRemoveSection}
              onMove={handleMoveSection} onTheme={handleSectionTheme}
              onCustomTheme={handleSectionCustomTheme}
              onAccent={handleSectionAccent}
              themes={themeCatalog.themes}
              resolveTheme={(section) => resolveSectionTheme(deck, section, themeCatalog.themes, subwayTone)}
              renderControls={(section) => (
                <div className="control-grid">
                    {section.controls.map((control, index) => (
                      <ControlTile
                        key={control.id}
                        control={control}
                        plugins={plugin.snapshots}
                        onRename={!desktop.live && !desktop.inflight && !desktop.pending ? () => {
                          setSelectedSectionId(section.id);
                          setSelectedControlId(control.id);
                          if (sidebar.collapsed) toggleSidebar();
                          window.requestAnimationFrame(() => {
                            const input = document.querySelector<HTMLInputElement>("#control-label");
                            input?.focus(); input?.select();
                          });
                        } : undefined}
                        onDelete={!desktop.live && !desktop.inflight && !desktop.pending ? () => {
                          commitDeck(removeControl(deck, page.id, control.id));
                          if (selectedControlId === control.id) setSelectedControlId(null);
                        } : undefined}
                        onDuplicate={!desktop.live && !desktop.inflight && !desktop.pending ? () => handleDuplicateControl(control.id) : undefined}
                        duplicateReason={pageControls(page).length >= MAX_CONTROLS_PER_PAGE ? `Page has ${MAX_CONTROLS_PER_PAGE} controls. Remove one first.` : undefined}
                        onRefresh={control.action === "plugin" && control.presentation === "value" && plugin.native ? () => plugin.readState(control.pluginId) : undefined}
                        variant="editor"
                        appearance={resolveSectionTheme(deck, section, themeCatalog.themes, subwayTone).appearance}
                        presentationProfile={resolveSectionTheme(deck, section, themeCatalog.themes).surface?.presentation}
                        order={!desktop.live ? { index, total: section.controls.length, move: handleMoveControl } : undefined}
                        semantics={desktop.live ? "live" : "preview"}
                        disabled={!!desktop.pending || (desktop.inflight && !["slider", "dial"].includes(effectivePresentation(control, plugin.snapshots)))}
                        transientDisabled={transientCommand && desktop.busyControlId !== control.id}
                        busy={desktop.busyControlId === control.id}
                        volume={previewVolumes[control.id] ?? controlVolume(control)}
                        selected={selectedControlId === control.id}
                        pressed={pressedId === control.id}
                        onPrimary={() => {
                          setSelectedSectionId(section.id);
                          setSelectedControlId(control.id);
                          if (!desktop.live && sidebar.collapsed) toggleSidebar();
                          if (desktop.live && effectivePresentation(control, plugin.snapshots) === "button") {
                            void desktop.press(control.id).then(() => { if (control.action === "plugin") void plugin.refreshSnapshots(); });
                          }
                        }}
                        onVolumeChange={(value) => {
                          if (control.action !== "volume") return;
                          if (desktop.live) rememberVolume(control, value);
                          else previewVolume(control, value);
                        }}
                        onVolumeCommit={(value) => {
                          if (desktop.live) void desktop.press(control.id, value).then(() => { if (control.action === "plugin") void plugin.refreshSnapshots(); });
                        }}
                      />
                    ))}
                    {section.controls.length === 0 ? (
                      <button
                        type="button"
                        className="empty-key"
                        disabled={pageControls(page).length >= MAX_CONTROLS_PER_PAGE}
                        onClick={() => { setSelectedSectionId(section.id); openActionPicker(); }}
                      >
                        <Plus size={20} aria-hidden="true" /> Add a control
                      </button>
                    ) : null}
                </div>
              )}
            />
            {!desktop.live ? <p className="reorder-note">Drag tiles or a section handle to reorder, or use Alt + arrow keys. Use Left / Right arrows to change pages.</p> : null}

          </section>

          <section className="inspector-dock" id="inspector-sidebar" aria-label="Control properties" hidden={sidebar.collapsed}>
            <Inspector
              key={selectedControl?.id ?? "empty"}
              control={selectedControl}
              workflows={deck.workflows}
              pageName={page.name}
              obs={obs}
              system={system}
              plugin={plugin}
              previewVolume={selectedControl ? previewVolumes[selectedControl.id] ?? controlVolume(selectedControl) : 0}
              onPatch={handlePatchControl}
              onRemove={handleRemoveControl}
              onPreviewPress={() => selectedControl && previewControl(selectedControl)}
              onPreviewVolume={(value) =>
                selectedControl && previewVolume(selectedControl, value)
              }
            />
            <WorkflowEditor deck={deck} disabled={desktop.live || desktop.inflight || !!desktop.pending || nativeLoading || !!nativeBlocked}
              obs={obs} system={system} plugin={plugin} onChange={commitDeck}
              runningWorkflowIds={workflowActivity.ids} workflowStatusError={workflowActivity.failed}
              onLocateControl={(pageId, sectionId, controlId) => {
                handleSelectPage(pageId);
                setSelectedSectionId(sectionId);
                setSelectedControlId(controlId);
                window.requestAnimationFrame(() => {
                  const tile = document.querySelector<HTMLElement>(`.control-tile[data-variant="editor"][data-control-id="${CSS.escape(controlId)}"]`);
                  tile?.scrollIntoView({ block: "center", inline: "nearest" });
                  tile?.querySelector<HTMLElement>(".tile-primary")?.focus({ preventScroll: true });
                });
              }} />
          </section>
          <ActionLibrary
            dialogRef={actionDialog} pageName={page.name} workflows={deck.workflows}
            manifests={enabledPluginManifests(plugin.snapshots)}
            disabled={pageControls(page).length >= MAX_CONTROLS_PER_PAGE} onAdd={handleAddControl}
          />
        </main>
      )}

      </div>
      <StatusFooter preferences={footer.value} native={nativeMode}
        service={service.status} serviceFailed={service.failed}
        pluginCount={enabledPluginManifests(plugin.snapshots).length}
        pluginsUnknown={nativeMode && (plugin.loading || !!plugin.catalogError)}
        live={desktop.live} canRun={route === "editor" && desktop.ready && !desktop.inflight && !desktop.pending}
        onEdit={desktop.preview} onRun={() => { setPreviewNotice(null); desktop.enter(); }}
        feedback={<>
          {volumeError ? <p className="footer-error" role="alert">{volumeError}</p> : null}
          {footer.error ? <p className="footer-error" role="alert">{footer.error}</p> : null}
          {appearance.error && route !== "settings" ? <p className="footer-error" role="alert">{appearance.error}</p> : null}
          {subwayError && route !== "settings" ? <p className="footer-error" role="alert">{subwayError}</p> : null}
          {route === "editor" ? <div className="workspace-feedback">
            {desktop.error || (desktop.result && desktop.result.state !== "confirmed" && desktop.result.code !== "media_key_sent") ? <p className={`native-feedback is-${desktop.result?.state ?? "failed"}`} role="alert">
              {desktop.error ?? desktop.result?.message}
            </p> : !desktop.live && previewNotice ? <p className="preview-feedback" role="status">{previewNotice}</p> : null}
            {desktop.pending ? <button type="button" className="button secondary" disabled={desktop.inflight} onClick={() => void desktop.check().then(() => plugin.refreshSnapshots())}>Check result</button> : null}
          </div> : null}
        </>} />
      <UpdateBanner />
    </div>
  );
}
