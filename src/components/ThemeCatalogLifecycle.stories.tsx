import { useCallback, useMemo, useRef, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import sample from "../../packages/themes/midnight-maze.zdeck-theme.json";
import { useInstalledThemes } from "../lib/customThemes";
import type { InstalledTheme, ThemeAdapter } from "../lib/customThemes";
import type { NativeThemeCatalogSummary } from "../lib/nativeThemeResources";
import { validateThemePackage } from "../lib/themePackage";
import type { CustomThemeReference } from "../lib/themePackage";

const digest = (n: number) => n.toString(16).padStart(2, "0").repeat(32);

/** Distinct installed themes per deferred list call, so a stale completion is visible. */
function readyTheme(n: number): InstalledTheme {
  const pkg = validateThemePackage({
    ...sample, id: `catalog-${n}`, name: `Catalog Theme ${n}`,
  })!;
  const reference: CustomThemeReference = { id: pkg.id, version: pkg.version, digest: digest(n) };
  return { package: pkg, reference, source: JSON.stringify(pkg) };
}

const nativeBrokenPkg = validateThemePackage({
  ...sample, id: "native-broken", name: "Native Broken Theme",
})!;
const NATIVE_BROKEN_REFERENCE: CustomThemeReference = {
  id: nativeBrokenPkg.id, version: nativeBrokenPkg.version, digest: digest(90),
};
const NATIVE_SUMMARY: NativeThemeCatalogSummary = {
  themes: [{
    package: nativeBrokenPkg,
    reference: NATIVE_BROKEN_REFERENCE,
    format: "json",
    availability: "unavailable",
    error: "The archive is missing on this desktop.",
    descriptorHint: null,
  }],
  error: null,
};

interface PendingCall {
  kind: "list" | "summary";
  n: number;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

type Variant = "legacy" | "native-summary";

/**
 * Drives the real `useInstalledThemes` through controlled deferred promises: no native IPC, and
 * every completion is settled explicitly from a play function.
 */
function ThemeCatalogHarness({ variant = "legacy" }: { variant?: Variant }) {
  const [adapterKey, setAdapterKey] = useState<"a" | "b">("a");
  const [enabled, setEnabled] = useState(true);
  const [pending, setPending] = useState<PendingCall[]>([]);
  const pendingRef = useRef<PendingCall[]>([]);
  const sequence = useRef(0);
  const failNext = useRef(false);

  const createDeferred = useCallback((kind: PendingCall["kind"]) => {
    let resolve!: (value: unknown) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<unknown>((res, rej) => { resolve = res; reject = rej; });
    sequence.current += 1;
    const call: PendingCall = { kind, n: sequence.current, resolve, reject };
    pendingRef.current = [...pendingRef.current, call];
    setPending(pendingRef.current);
    return { call, promise };
  }, []);

  const settle = (n: number, action: "resolve" | "reject") => {
    const call = pendingRef.current.find((entry) => entry.n === n);
    if (!call) return;
    pendingRef.current = pendingRef.current.filter((entry) => entry.n !== n);
    setPending(pendingRef.current);
    if (action === "reject") { call.reject(new Error("Native catalog failed.")); return; }
    call.resolve(call.kind === "summary" ? NATIVE_SUMMARY : [readyTheme(call.n)]);
  };

  const legacyList = useCallback((): Promise<InstalledTheme[]> => {
    const { call, promise } = createDeferred("list");
    if (failNext.current) {
      failNext.current = false;
      pendingRef.current = pendingRef.current.filter((entry) => entry.n !== call.n);
      setPending(pendingRef.current);
      call.reject(new Error("Native catalog failed."));
    }
    return promise as Promise<InstalledTheme[]>;
  }, [createDeferred]);

  const adapterA = useMemo<ThemeAdapter>(() => ({
    available: () => true,
    list: legacyList,
    pick: async () => null,
    install: async () => { throw new Error("Install is not used in this story."); },
    remove: async () => {},
  }), [legacyList]);
  const adapterB = useMemo<ThemeAdapter>(() => ({
    available: () => true,
    list: legacyList,
    pick: async () => null,
    install: async () => { throw new Error("Install is not used in this story."); },
    remove: async () => {},
  }), [legacyList]);
  const summaryAdapter = useMemo<ThemeAdapter>(() => ({
    available: () => true,
    list: async () => { throw new Error("The legacy list must not run when a summary exists."); },
    summary: async () => {
      const { promise } = createDeferred("summary");
      return promise as Promise<NativeThemeCatalogSummary>;
    },
    pick: async () => null,
    install: async () => { throw new Error("Install is not used in this story."); },
    remove: async () => {},
  }), [createDeferred]);

  const adapter = variant === "native-summary"
    ? summaryAdapter
    : adapterKey === "a" ? adapterA : adapterB;
  const catalog = useInstalledThemes(adapter, enabled);

  return (
    <div style={{ width: 720, maxWidth: "100%" }}>
      <div role="group" aria-label="Catalog controls">
        <button type="button" onClick={() => setAdapterKey((key) => (key === "a" ? "b" : "a"))}>Switch adapter</button>
        <button type="button" onClick={() => setEnabled((value) => !value)}>{enabled ? "Disable" : "Enable"}</button>
        <button type="button" onClick={() => { void catalog.refresh(); }}>Refresh</button>
        {variant === "legacy"
          ? <button type="button" onClick={() => { failNext.current = true; }}>Fail next refresh</button>
          : null}
      </div>
      <div data-testid="status" data-loading={String(catalog.loading)} data-rows={catalog.rows.length}>
        {catalog.loading ? "Loading catalog" : "Catalog idle"} / {catalog.rows.length} rows
      </div>
      {catalog.error ? <p role="alert" data-testid="error">{catalog.error}</p> : null}
      <ul data-testid="rows">
        {catalog.rows.map((row) => (
          <li
            key={`${row.reference.id}@${row.reference.version}`}
            data-testid="row"
            data-id={row.reference.id}
            data-version={row.reference.version}
            data-status={row.status}
            data-has-theme={String(row.theme !== null)}
            data-has-source={String(row.theme !== null && "source" in row.theme)}
            data-package-name={row.package?.name ?? ""}
          >
            <span data-testid="row-name">{row.theme?.package.name ?? "none"}</span>
            <span data-testid="row-error">{row.error ?? ""}</span>
          </li>
        ))}
      </ul>
      <div data-testid="pending">
        {pending.map((call) => (
          <div key={call.n}>
            <button type="button" onClick={() => settle(call.n, "resolve")}>
              {call.kind === "summary" ? "Resolve catalog summary" : `Resolve call ${call.n}`}
            </button>
            <button type="button" onClick={() => settle(call.n, "reject")}>{`Reject call ${call.n}`}</button>
          </div>
        ))}
      </div>
    </div>
  );
}

const meta = {
  title: "Settings/Theme catalog lifecycle",
  component: ThemeCatalogHarness,
  parameters: { layout: "padded" },
} satisfies Meta<typeof ThemeCatalogHarness>;
export default meta;
type Story = StoryObj<typeof meta>;

const status = (canvas: ReturnType<typeof within>) => canvas.getByTestId("status");
const rows = (canvas: ReturnType<typeof within>) => canvas.queryAllByTestId("row");
const resolveButton = (n: number) => ({ name: `Resolve call ${n}` });

export const OutOfOrderRefreshKeepsNewest: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.queryByRole("button", resolveButton(1))).not.toBeNull());
    await userEvent.click(canvas.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(canvas.queryByRole("button", resolveButton(2))).not.toBeNull());
    await userEvent.click(canvas.getByRole("button", resolveButton(2)));
    await waitFor(() => expect(rows(canvas)).toHaveLength(1));
    expect(canvas.getByTestId("row-name")).toHaveTextContent("Catalog Theme 2");
    // The older in-flight completion must not paint over the newer one.
    await userEvent.click(canvas.getByRole("button", resolveButton(1)));
    await waitFor(() => expect(canvas.queryByRole("button", resolveButton(1))).toBeNull());
    expect(canvas.getByTestId("row-name")).toHaveTextContent("Catalog Theme 2");
    expect(status(canvas)).toHaveAttribute("data-loading", "false");
  },
};

export const AdapterChangeDropsOldCompletion: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.queryByRole("button", resolveButton(1))).not.toBeNull());
    await userEvent.click(canvas.getByRole("button", { name: "Switch adapter" }));
    await waitFor(() => expect(canvas.queryByRole("button", resolveButton(2))).not.toBeNull());
    // Rows from the previous adapter are gone immediately, before the new list resolves.
    expect(rows(canvas)).toHaveLength(0);
    await userEvent.click(canvas.getByRole("button", resolveButton(1)));
    await waitFor(() => expect(canvas.queryByRole("button", resolveButton(1))).toBeNull());
    expect(rows(canvas)).toHaveLength(0);
    await userEvent.click(canvas.getByRole("button", resolveButton(2)));
    await waitFor(() => expect(rows(canvas)).toHaveLength(1));
    expect(canvas.getByTestId("row-name")).toHaveTextContent("Catalog Theme 2");
  },
};

export const DisableDropsPendingAndReenableStartsFresh: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.queryByRole("button", resolveButton(1))).not.toBeNull());
    await userEvent.click(canvas.getByRole("button", { name: "Disable" }));
    expect(status(canvas)).toHaveAttribute("data-loading", "false");
    expect(rows(canvas)).toHaveLength(0);
    await userEvent.click(canvas.getByRole("button", resolveButton(1)));
    await waitFor(() => expect(canvas.queryByRole("button", resolveButton(1))).toBeNull());
    expect(rows(canvas)).toHaveLength(0);
    expect(canvas.queryByTestId("error")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Enable" }));
    await waitFor(() => expect(canvas.queryByRole("button", resolveButton(2))).not.toBeNull());
    await userEvent.click(canvas.getByRole("button", resolveButton(2)));
    await waitFor(() => expect(rows(canvas)).toHaveLength(1));
    expect(canvas.getByTestId("row-name")).toHaveTextContent("Catalog Theme 2");
  },
};

export const FailedRefreshKeepsMetadataAndRetryRecovers: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.queryByRole("button", resolveButton(1))).not.toBeNull());
    await userEvent.click(canvas.getByRole("button", resolveButton(1)));
    await waitFor(() => expect(canvas.getByTestId("row")).toHaveAttribute("data-status", "ready"));
    await userEvent.click(canvas.getByRole("button", { name: "Fail next refresh" }));
    await userEvent.click(canvas.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(canvas.getByTestId("error")).toHaveTextContent("Native catalog failed."));
    const row = canvas.getByTestId("row");
    expect(row).toHaveAttribute("data-status", "unavailable");
    expect(row).toHaveAttribute("data-id", "catalog-1");
    expect(row).toHaveAttribute("data-package-name", "Catalog Theme 1");
    expect(canvas.getByTestId("row-name")).toHaveTextContent("none");
    expect(canvas.getByTestId("row-error")).toHaveTextContent("Native catalog failed.");
    expect(status(canvas)).toHaveAttribute("data-loading", "false");
    // Retry re-reads the catalog and recovers the row.
    await userEvent.click(canvas.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(canvas.queryByRole("button", resolveButton(3))).not.toBeNull());
    await userEvent.click(canvas.getByRole("button", resolveButton(3)));
    await waitFor(() => expect(canvas.getByTestId("row")).toHaveAttribute("data-status", "ready"));
    expect(canvas.getByTestId("row-name")).toHaveTextContent("Catalog Theme 3");
    expect(canvas.queryByTestId("error")).toBeNull();
  },
};

export const LegacyReadySourceMapsWithoutPreparedFrame: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.queryByRole("button", resolveButton(1))).not.toBeNull());
    await userEvent.click(canvas.getByRole("button", resolveButton(1)));
    await waitFor(() => expect(rows(canvas)).toHaveLength(1));
    const row = canvas.getByTestId("row");
    expect(row).toHaveAttribute("data-status", "ready");
    expect(row).toHaveAttribute("data-has-theme", "true");
    expect(row).toHaveAttribute("data-has-source", "true");
    expect(canvas.getByTestId("row-name")).toHaveTextContent("Catalog Theme 1");
    expect(status(canvas)).toHaveAttribute("data-loading", "false");
    expect(canvas.queryByTestId("error")).toBeNull();
  },
};

export const NativeSummaryUnavailableKeepsMetadata: Story = {
  args: { variant: "native-summary" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.queryByRole("button", { name: "Resolve catalog summary" })).not.toBeNull());
    await userEvent.click(canvas.getByRole("button", { name: "Resolve catalog summary" }));
    await waitFor(() => expect(rows(canvas)).toHaveLength(1));
    const row = canvas.getByTestId("row");
    expect(row).toHaveAttribute("data-status", "unavailable");
    expect(row).toHaveAttribute("data-id", "native-broken");
    expect(row).toHaveAttribute("data-version", NATIVE_BROKEN_REFERENCE.version);
    expect(row).toHaveAttribute("data-has-theme", "false");
    expect(row).toHaveAttribute("data-package-name", "Native Broken Theme");
    expect(canvas.getByTestId("row-name")).toHaveTextContent("none");
    expect(canvas.getByTestId("row-error")).toHaveTextContent("The archive is missing on this desktop.");
    expect(canvas.getByTestId("error")).toHaveTextContent("The archive is missing on this desktop.");
    expect(status(canvas)).toHaveAttribute("data-loading", "false");
  },
};
