import { useMemo, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import sample from "../../packages/themes/midnight-maze.zdeck-theme.json";
import { validateThemePackage } from "../lib/themePackage";
import type { CustomThemeReference } from "../lib/themePackage";
import type { InstalledTheme, ThemeAdapter } from "../lib/customThemes";
import type { PreparedRuntimeTheme, RuntimeThemeRow } from "../lib/runtimeThemes";
import { VALIDATOR_VERSION, type ValidatedThemeAssetDescriptor } from "../lib/themeAssetDescriptor";
import { presentationProfiles, validateThemePresentation } from "../lib/themePresentation";
import type { ThemeLinkView } from "../lib/nativeThemeLink";
import { ThemesSettingsCard } from "./ThemesSettingsCard";

const pkg = validateThemePackage(sample)!;
const SOURCE = JSON.stringify(pkg);
const localPkg = validateThemePackage({ ...sample, id: "local-preview", name: "Local Preview Theme" })!;
const LOCAL_SOURCE = JSON.stringify(localPkg);
const reference: CustomThemeReference = { id: pkg.id, version: pkg.version, digest: "a".repeat(64) };
const installed: InstalledTheme = { package: pkg, reference, source: SOURCE };
const linkedReview = {
  reviewId: "c".repeat(32),
  id: pkg.id,
  version: pkg.version,
  sha256: reference.digest,
};
const LINK_READY: ThemeLinkView = { busy: false, review: linkedReview, source: SOURCE, error: null };
const reopenedReview = { ...linkedReview, reviewId: "e".repeat(32), sha256: "b".repeat(64) };
const LINK_REOPENED: ThemeLinkView = { busy: false, review: reopenedReview, source: SOURCE, error: null };
const LINK_BUSY: ThemeLinkView = { busy: true, review: linkedReview, source: null, error: null };
const LINK_ERROR: ThemeLinkView = {
  busy: false,
  review: linkedReview,
  source: null,
  error: "The theme link could not be downloaded from the configured registry website.",
};

const pendingPkg = validateThemePackage({ ...sample, id: "pending-theme", name: "Pending Theme" })!;
const unavailablePkg = validateThemePackage({ ...sample, id: "broken-theme", name: "Broken Theme" })!;
const pendingRow: RuntimeThemeRow = {
  reference: { id: pendingPkg.id, version: pendingPkg.version, digest: "e".repeat(64) },
  package: pendingPkg, status: "pending", theme: null, error: null, authority: "native",
};
const unavailableRow: RuntimeThemeRow = {
  reference: { id: unavailablePkg.id, version: unavailablePkg.version, digest: "f".repeat(64) },
  package: unavailablePkg, status: "unavailable", theme: null,
  error: "The archive is unavailable.", authority: "native",
};
const preparedReference = { id: pkg.id, version: pkg.version, digest: "d".repeat(64) };
const preparedDescriptor: ValidatedThemeAssetDescriptor = {
  schema: 1,
  reference: preparedReference,
  validatorVersion: VALIDATOR_VERSION,
  package: pkg,
  presentation: validateThemePresentation(structuredClone(presentationProfiles.glass))!,
  css: ".prepared{}",
  urls: [],
  assets: [],
  licenseText: "MIT\n",
};
const preparedTheme: PreparedRuntimeTheme = {
  kind: "prepared",
  package: pkg,
  reference: preparedReference,
  descriptor: preparedDescriptor,
  load: async () => new Uint8Array(),
};
const preparedRow: RuntimeThemeRow = {
  reference: preparedReference, package: pkg, status: "ready", theme: preparedTheme,
  error: null, authority: "native",
};

type Fixture = {
  initialThemes?: InstalledTheme[];
  initialRows?: RuntimeThemeRow[];
  pick?: () => Promise<string | null>;
  installError?: string;
  removeError?: string;
  width?: number;
  initialLink?: ThemeLinkView | null;
  holdLinkOnDismiss?: boolean;
  afterDismissLink?: ThemeLinkView | null;
  lateLink?: ThemeLinkView | null;
};

function ThemesHarness({ initialThemes = [], initialRows, pick = async () => SOURCE, installError, removeError, width = 720, initialLink = null, holdLinkOnDismiss = false, afterDismissLink = null, lateLink = null }: Fixture) {
  const [themes, setThemes] = useState(initialThemes);
  const [rows, setRows] = useState(initialRows ?? []);
  const [link, setLink] = useState<ThemeLinkView | null>(initialLink);
  const [events, setEvents] = useState<string[]>([]);
  const log = (event: string) => setEvents((current) => [...current, event]);
  const adapter: ThemeAdapter = useMemo(() => ({
    available: () => true,
    list: async () => themes,
    pick: async () => {
      log("pick");
      const source = await pick();
      if (source !== null && lateLink) setTimeout(() => setLink(lateLink), 0);
      return source;
    },
    install: async () => {
      log("install");
      if (installError) throw new Error(installError);
      const next = { ...installed, reference: { ...reference, digest: "b".repeat(64) } };
      setThemes([next]);
      return next;
    },
    remove: async () => {
      log("remove");
      if (removeError) throw new Error(removeError);
      setThemes([]);
      setRows([]);
    },
  }), [themes, pick, installError, removeError, lateLink]);
  return (
    <div style={{ width, maxWidth: "100%" }} data-events={events.join(",")}>
      <ThemesSettingsCard adapter={adapter} themes={themes} catalogRows={initialRows ? rows : undefined}
        loading={false} loadError={null}
        onRefresh={async () => log("refresh")}
        onUseTheme={(theme) => log(`use:${theme.reference.digest}`)}
        isInUse={() => false}
        link={link}
        onLinkDismiss={(reviewId) => {
          log(`dismiss:${reviewId}`);
          if (!holdLinkOnDismiss) setLink(null);
          else if (afterDismissLink) setTimeout(() => setLink(afterDismissLink), 0);
        }}
        onLinkRetry={(reviewId) => log(`retry:${reviewId}`)} />
    </div>
  );
}

const meta = {
  title: "Settings/External themes",
  component: ThemesHarness,
  args: {},
  parameters: { layout: "padded" },
} satisfies Meta<typeof ThemesHarness>;
export default meta;
type Story = StoryObj<typeof meta>;

const events = (canvasElement: HTMLElement) => canvasElement.querySelector<HTMLElement>("[data-events]")?.dataset.events ?? "";

export const ImportCancel: Story = {
  args: { pick: async () => null },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Import theme file…" }));
    await waitFor(() => expect(events(canvasElement)).toContain("pick"));
    expect(canvas.queryByRole("button", { name: "Install theme" })).toBeNull();
    expect(events(canvasElement)).not.toContain("install");
  },
};

export const InvalidPackage: Story = {
  args: { pick: async () => "{}" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Import theme file…" }));
    await waitFor(() => expect(canvas.getByRole("alert")).toHaveTextContent("not a valid theme package"));
    expect(canvas.queryByRole("button", { name: "Install theme" })).toBeNull();
    expect(events(canvasElement)).not.toContain("install");
  },
};

export const InstallPreviewDoesNotApply: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Import theme file…" }));
    await waitFor(() => expect(canvas.getByText("Midnight Maze")).toBeVisible());
    expect(canvas.getByText("Preview only. No appearance has been saved.")).toBeVisible();
    expect(canvasElement.querySelector(".theme-preview .control-tile")).not.toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Install theme" }));
    await waitFor(() => expect(events(canvasElement)).toContain("install"));
    expect(events(canvasElement)).not.toContain("use:");
    expect(canvasElement.querySelector(".theme-row[data-theme-id='midnight-maze']")).not.toBeNull();
  },
};

export const ExplicitUseForDeck: Story = {
  args: { initialThemes: [installed] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Use for deck" }));
    await waitFor(() => expect(events(canvasElement)).toContain("use:"));
    expect(events(canvasElement)).toContain(reference.digest);
  },
};

export const RemoveFailure: Story = {
  args: { initialThemes: [installed], removeError: "Theme is in use by a saved deck." },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(canvas.getByRole("alert")).toHaveTextContent("Theme is in use by a saved deck."));
    expect(events(canvasElement)).toContain("remove");
  },
};

export const PendingCatalogRowDisablesUse: Story = {
  args: { initialRows: [pendingRow] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    expect(canvas.getByText("Pending Theme")).toBeVisible();
    expect(canvas.getByText(/Loading this theme's resources/)).toBeVisible();
    expect(canvas.getByRole("button", { name: "Use for deck" })).toBeDisabled();
    expect(canvas.queryByRole("alert")).toBeNull();
  },
};

export const UnavailableCatalogRowCanBeRemoved: Story = {
  args: { initialRows: [unavailableRow] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    expect(canvas.getByRole("alert")).toHaveTextContent("The archive is unavailable.");
    expect(canvas.getByRole("button", { name: "Use for deck" })).toBeDisabled();
    await userEvent.click(canvas.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(events(canvasElement)).toContain("remove"));
  },
};

export const PreparedCatalogRowAppliesWithoutSource: Story = {
  args: { initialRows: [preparedRow] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Use for deck" }));
    await waitFor(() => expect(events(canvasElement)).toContain(`use:${preparedReference.digest}`));
  },
};

export const RestartWithProvidedCatalog: Story = {
  args: { initialThemes: [installed] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    expect(canvas.getByText("Midnight Maze")).toBeVisible();
    expect(canvas.getByText("SHA-256")).toBeVisible();
    expect(canvas.getByText(reference.digest)).toBeVisible();
    expect(canvasElement.textContent).toContain("Zane Helton");
    expect(events(canvasElement)).toBe("");
  },
};

export const Narrow: Story = {
  args: { initialThemes: [installed], width: 320 },
  play: async ({ canvasElement }) => {
    const row = canvasElement.querySelector<HTMLElement>(".theme-row")!;
    expect(row.getBoundingClientRect().width).toBeLessThanOrEqual(320);
  },
};

export const LinkedPreviewRequiresExplicitInstall: Story = {
  args: { initialLink: LINK_READY },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.getByText("Midnight Maze")).toBeVisible());
    expect(canvas.getByText(/Nothing has been installed or applied/)).toBeVisible();
    expect(canvas.getByText(linkedReview.sha256)).toBeVisible();
    expect(events(canvasElement)).not.toContain("install");
    await userEvent.click(canvas.getByRole("button", { name: "Install theme" }));
    await waitFor(() => expect(events(canvasElement)).toContain("install"));
    expect(events(canvasElement)).not.toContain("use:");
    expect(events(canvasElement)).toContain(`dismiss:${linkedReview.reviewId}`);
  },
};

export const LinkedPreviewCancelDoesNotInstall: Story = {
  args: { initialLink: LINK_READY },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.getByText("Midnight Maze")).toBeVisible());
    await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(events(canvasElement)).toContain(`dismiss:${linkedReview.reviewId}`));
    expect(events(canvasElement)).not.toContain("install");
    expect(canvas.queryByRole("button", { name: "Install theme" })).toBeNull();
  },
};

export const LinkedPreviewCancelSurvivesDelayedDismissal: Story = {
  args: { initialLink: LINK_READY, holdLinkOnDismiss: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.getByText("Midnight Maze")).toBeVisible());
    await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(events(canvasElement)).toContain(`dismiss:${linkedReview.reviewId}`));
    await new Promise((done) => setTimeout(done, 50));
    expect(canvas.queryByRole("button", { name: "Install theme" })).toBeNull();
    expect(events(canvasElement)).not.toContain("install");
  },
};

export const LinkProgressWaitsForLongDownloads: Story = {
  args: { initialLink: LINK_BUSY },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    expect(canvas.queryByText(/Downloading and validating/)).toBeNull();
    await waitFor(() => expect(canvas.getByText(/Downloading and validating/)).toBeVisible(), { timeout: 2000 });
  },
};

export const LinkedPreviewReopensForNewReview: Story = {
  args: { initialLink: LINK_READY, holdLinkOnDismiss: true, afterDismissLink: LINK_REOPENED },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.getByText("Midnight Maze")).toBeVisible());
    await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(canvas.getByRole("button", { name: "Install theme" })).toBeVisible());
    expect(canvas.getByText(reopenedReview.sha256)).toBeVisible();
  },
};

export const LocalPreviewSurvivesArrivingLink: Story = {
  args: { pick: async () => LOCAL_SOURCE, lateLink: LINK_READY },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Import theme file…" }));
    await waitFor(() => expect(canvas.getByText("Local Preview Theme")).toBeVisible());
    await waitFor(() => expect(canvas.getByText(/A registry theme link is ready/)).toBeVisible());
    expect(canvas.getByText("Local Preview Theme")).toBeVisible();
    expect(canvas.queryByText("Midnight Maze")).toBeNull();
    expect(events(canvasElement)).not.toContain("install");
  },
};

export const LinkedPreviewRetryAndDismissRecovery: Story = {
  args: { initialLink: LINK_ERROR },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.getByRole("alert")).toHaveTextContent("could not be downloaded"));
    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(events(canvasElement)).toContain(`retry:${linkedReview.reviewId}`));
    await userEvent.click(canvas.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(events(canvasElement)).toContain(`dismiss:${linkedReview.reviewId}`));
    expect(events(canvasElement)).not.toContain("install");
    expect(canvas.queryByRole("alert")).toBeNull();
  },
};
