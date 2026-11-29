import { useRef, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import sample from "../../packages/themes/midnight-maze.zdeck-theme.json";
import { validateThemePackage } from "../lib/themePackage";
import type { ThemeAssetReviewView } from "../lib/themeAssetReview";
import { ThemeAssetReview } from "./ThemeAssetReview";

const pkg = validateThemePackage(sample)!;
const review = (reviewId = "a".repeat(32), licenseText = "MIT License\n\nPermission is hereby granted."): ThemeAssetReviewView => ({
  reviewId,
  package: pkg,
  reference: { id: pkg.id, version: pkg.version, digest: "b".repeat(64) },
  validatorVersion: "theme-assets-1",
  descriptorDigest: "c".repeat(64),
  descriptorBytes: 4096,
  assetCount: 2,
  licenseText,
});

function InspectHarness({ licenseText }: { licenseText?: string }) {
  const [value] = useState(() => review("a".repeat(32), licenseText));
  return <ThemeAssetReview review={value} onInstall={async () => {}} onCancel={async () => {}} />;
}

function InstallHarness({ failUse = false }: { failUse?: boolean }) {
  const [installs, setInstalls] = useState(0);
  const [uses, setUses] = useState(0);
  return <>
    <ThemeAssetReview review={review()} onInstall={async () => { setInstalls((count) => count + 1); }}
      onCancel={async () => {}}
      onUse={async () => {
        setUses((count) => count + 1);
        if (failUse) throw new Error("/Users/me/secret theme apply failed");
      }} />
    <output aria-label="installs">{installs}</output>
    <output aria-label="uses">{uses}</output>
  </>;
}

function PendingHarness() {
  const [installs, setInstalls] = useState(0);
  return <>
    <ThemeAssetReview review={review()} onInstall={() => {
      setInstalls((count) => count + 1);
      return new Promise<void>(() => {});
    }} onCancel={async () => {}} />
    <output aria-label="installs">{installs}</output>
  </>;
}

function PendingCancelHarness() {
  const [installs, setInstalls] = useState(0);
  const [cancels, setCancels] = useState(0);
  return <>
    <ThemeAssetReview review={review()} onInstall={async () => { setInstalls((count) => count + 1); }}
      onCancel={() => { setCancels((count) => count + 1); return new Promise<void>(() => {}); }} />
    <output aria-label="installs">{installs}</output>
    <output aria-label="cancels">{cancels}</output>
  </>;
}

function ExpiredHarness({ code }: { code: "expired" | "stale" }) {
  const [value, setValue] = useState(() => review());
  const [fresh, setFresh] = useState(0);
  return <>
    <ThemeAssetReview review={value}
      onInstall={async () => { throw { code, message: "/Users/me/review.zip" }; }}
      onCancel={async () => {}}
      onNewReview={() => {
        setFresh((count) => count + 1);
        setValue(review("d".repeat(32)));
      }} />
    <output aria-label="new reviews">{fresh}</output>
  </>;
}

function UncertainHarness({ error }: { error: unknown }) {
  return <ThemeAssetReview review={review()} onInstall={async () => { throw error; }} onCancel={async () => {}} />;
}

function CancelFailureHarness() {
  return <ThemeAssetReview review={review()} onInstall={async () => {}} onCancel={async () => {
    throw { code: "busy", message: "/Users/me/secret" };
  }} />;
}

function ReplacementHarness() {
  const [value, setValue] = useState(() => review());
  const [used, setUsed] = useState(false);
  const resolve = useRef<(() => void) | null>(null);
  return <>
    <ThemeAssetReview review={value}
      onInstall={() => new Promise<void>((done) => { resolve.current = done; })}
      onCancel={async () => {}}
      onUse={() => { setUsed(true); }} />
    <button type="button" onClick={() => setValue(review("d".repeat(32)))}>Replace review</button>
    <button type="button" onClick={() => resolve.current?.()}>Complete old install</button>
    <output aria-label="used">{used ? "yes" : "no"}</output>
  </>;
}

const meta = { title: "Settings/Theme asset review", component: InspectHarness } satisfies Meta<typeof InspectHarness>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Inspect: Story = {
  play: async ({ canvasElement }) => {
    const ui = within(canvasElement);
    await expect(ui.getByRole("heading", { name: "Review theme archive" })).toBeVisible();
    await expect(ui.getByText("midnight-maze 0.1.0 · Zane Helton")).toBeVisible();
    await expect(ui.getByText("b".repeat(64))).toBeVisible();
    await expect(ui.getByText("2 normalized assets")).toBeVisible();
    await expect(ui.queryByText(/not a rights/)).not.toBeVisible();
    const preview = canvasElement.querySelector<HTMLElement>(".theme-preview")!;
    await expect(getComputedStyle(preview).getPropertyValue("--bg").trim()).toBe(pkg.appearance.colors.bg);
    await userEvent.click(ui.getByText("License text"));
    await expect(ui.getByText(/Permission is hereby granted/)).toBeVisible();
    await expect(ui.getByRole("button", { name: "Install theme" })).toBeEnabled();
    await expect(ui.getByRole("button", { name: "Cancel" })).toBeEnabled();
    await expect(ui.queryByRole("button", { name: "Use for deck" })).toBeNull();
  },
};

export const InstallThenUse: Story = {
  render: () => <InstallHarness />,
  play: async ({ canvasElement }) => {
    const ui = within(canvasElement);
    await userEvent.click(ui.getByRole("button", { name: "Install theme" }));
    const useButton = await ui.findByRole("button", { name: "Use for deck" });
    await expect(ui.getByLabelText("installs")).toHaveTextContent("1");
    await expect(ui.getByLabelText("uses")).toHaveTextContent("0");
    await expect(ui.queryByRole("button", { name: "Install theme" })).toBeNull();
    await userEvent.click(useButton);
    await waitFor(() => expect(ui.getByLabelText("uses")).toHaveTextContent("1"));
    await expect(useButton).toBeEnabled();
  },
};

export const PendingInstall: Story = {
  render: () => <PendingHarness />,
  play: async ({ canvasElement }) => {
    const ui = within(canvasElement);
    const install = ui.getByRole("button", { name: "Install theme" });
    await userEvent.click(install);
    await expect(install).toBeDisabled();
    await userEvent.click(install);
    await expect(ui.getByLabelText("installs")).toHaveTextContent("1");
    await expect(ui.getByRole("button", { name: "Cancel" })).toBeDisabled();
    await expect(ui.queryByText(/Installing this exact reviewed theme/)).not.toBeInTheDocument();
    await expect(ui.queryByRole("button", { name: "Use for deck" })).toBeNull();
  },
};

export const PendingCancelBlocksInstall: Story = {
  render: () => <PendingCancelHarness />,
  play: async ({ canvasElement }) => {
    const ui = within(canvasElement);
    await userEvent.dblClick(ui.getByRole("button", { name: "Cancel" }));
    await expect(ui.getByRole("button", { name: "Cancel" })).toBeDisabled();
    await expect(ui.getByRole("button", { name: "Install theme" })).toBeDisabled();
    await userEvent.click(ui.getByRole("button", { name: "Install theme" }));
    await expect(ui.getByLabelText("installs")).toHaveTextContent("0");
    await expect(ui.getByLabelText("cancels")).toHaveTextContent("1");
  },
};

export const Expired: Story = {
  render: () => <ExpiredHarness code="expired" />,
  play: async ({ canvasElement }) => {
    const ui = within(canvasElement);
    await userEvent.click(ui.getByRole("button", { name: "Install theme" }));
    await expect(await ui.findByRole("alert")).toHaveTextContent("has expired");
    await expect(ui.getByRole("alert")).not.toHaveTextContent("Users");
    await expect(ui.queryByRole("button", { name: "Install theme" })).toBeNull();
    await expect(ui.queryByRole("button", { name: "Use for deck" })).toBeNull();
    await userEvent.click(ui.getByRole("button", { name: "Start new review" }));
    await expect(ui.getByLabelText("new reviews")).toHaveTextContent("1");
    await expect(ui.getByRole("button", { name: "Install theme" })).toBeEnabled();
  },
};

export const Stale: Story = {
  render: () => <ExpiredHarness code="stale" />,
  play: async ({ canvasElement }) => {
    const ui = within(canvasElement);
    await userEvent.click(ui.getByRole("button", { name: "Install theme" }));
    await expect(await ui.findByRole("alert")).toHaveTextContent("no longer current");
    await expect(ui.getByRole("button", { name: "Start new review" })).toBeVisible();
    await expect(ui.queryByRole("button", { name: "Install theme" })).toBeNull();
  },
};

export const UncertainInstall: Story = {
  render: () => <UncertainHarness error={{ code: "failed", message: "/Users/me/theme.zip" }} />,
  play: async ({ canvasElement }) => {
    const ui = within(canvasElement);
    await userEvent.click(ui.getByRole("button", { name: "Install theme" }));
    const alert = await ui.findByRole("alert");
    await expect(alert).toHaveTextContent("could not be confirmed");
    await expect(alert).not.toHaveTextContent("Users");
    await expect(ui.getByRole("button", { name: "Install theme" })).toBeDisabled();
    await expect(ui.getByRole("button", { name: "Cancel" })).toBeEnabled();
  },
};

export const UnknownError: Story = {
  render: () => <UncertainHarness error={new Error("/Users/me/secret.zip")} />,
  play: async ({ canvasElement }) => {
    const ui = within(canvasElement);
    await userEvent.click(ui.getByRole("button", { name: "Install theme" }));
    const alert = await ui.findByRole("alert");
    await expect(alert).toHaveTextContent("Nothing was applied to a deck");
    await expect(alert).not.toHaveTextContent("secret");
    await expect(ui.getByRole("button", { name: "Install theme" })).toBeDisabled();
  },
};

export const CancelFailure: Story = {
  render: () => <CancelFailureHarness />,
  play: async ({ canvasElement }) => {
    const ui = within(canvasElement);
    await userEvent.click(ui.getByRole("button", { name: "Cancel" }));
    await expect(await ui.findByRole("alert")).toHaveTextContent("Cancel is unavailable");
    await expect(ui.getByRole("alert")).not.toHaveTextContent("Users");
    await expect(ui.getByRole("heading", { name: "Review theme archive" })).toBeVisible();
    await expect(ui.getByRole("button", { name: "Cancel" })).toBeEnabled();
  },
};

export const ReviewReplacement: Story = {
  render: () => <ReplacementHarness />,
  play: async ({ canvasElement }) => {
    const ui = within(canvasElement);
    await userEvent.click(ui.getByRole("button", { name: "Install theme" }));
    await expect(ui.getByRole("button", { name: "Install theme" })).toBeDisabled();
    await userEvent.click(ui.getByRole("button", { name: "Replace review" }));
    await expect(ui.getByRole("button", { name: "Install theme" })).toBeEnabled();
    await userEvent.click(ui.getByRole("button", { name: "Complete old install" }));
    await new Promise((done) => setTimeout(done, 20));
    await expect(ui.queryByRole("button", { name: "Use for deck" })).toBeNull();
    await expect(ui.getByLabelText("used")).toHaveTextContent("no");
    await expect(ui.getByRole("button", { name: "Install theme" })).toBeEnabled();
  },
};

export const UseFailure: Story = {
  render: () => <InstallHarness failUse />,
  play: async ({ canvasElement }) => {
    const ui = within(canvasElement);
    await userEvent.click(ui.getByRole("button", { name: "Install theme" }));
    await userEvent.click(await ui.findByRole("button", { name: "Use for deck" }));
    await expect(await ui.findByRole("alert")).toHaveTextContent("could not be applied");
    await expect(ui.getByRole("alert")).not.toHaveTextContent("Users");
    await expect(ui.getByRole("button", { name: "Use for deck" })).toBeEnabled();
  },
};

export const LicenseTextIsEscaped: Story = {
  render: () => <InspectHarness licenseText={'MIT\n<img src=x onerror="globalThis.pwned = true">'} />,
  play: async ({ canvasElement }) => {
    const ui = within(canvasElement);
    await userEvent.click(ui.getByText("License text"));
    await expect(ui.getByText(/<img src=x/)).toBeVisible();
    await expect(canvasElement.querySelector("img")).toBeNull();
  },
};
