import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import type { RemoteDevice } from "../lib/nativeRemote";
import { RemoteSettingsCard } from "./RemoteSettingsCard";
import { SettingsSections } from "./SettingsSections";

const calls = fn();
const scrolls = fn();
let devices: RemoteDevice[] = [];
let finishApproval: (() => void) | undefined;
let finishInvitation: (() => void) | undefined;
let holdInvitation = false;
function Example() {
  const [open, setOpen] = useState(true);
  if (!open) return <p>Editor</p>;
  return <main className="settings-view"><SettingsSections general={<><p>General preferences</p><button type="button" onClick={() => setOpen(false)}>Leave Settings</button></>} integrations={<p>OBS</p>}
    themes={<p>Themes</p>} plugins={<p>Plugins</p>} footer={<p>Toolbar</p>} phone={(active) => <RemoteSettingsCard active={active} />} /></main>;
}
const meta = {
  title: "Settings/Phone pairing",
  component: Example,
  decorators: [(Story) => <div onClick={(event) => {
    const href = (event.target as Element).closest("a")?.getAttribute("href");
    if (!href?.startsWith("#/settings/")) return;
    event.preventDefault();
    window.history.pushState(null, "", href);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  }}><Story /></div>],
  beforeEach: ({ parameters }) => {
    const hash = window.location.hash;
    window.history.replaceState(null, "", `#/settings/${parameters.settingsSection ?? "phone"}`);
    const tauri = Object.getOwnPropertyDescriptor(globalThis, "isTauri");
    Object.defineProperty(globalThis, "isTauri", { configurable: true, value: true });
    calls.mockClear(); scrolls.mockClear(); finishApproval = undefined; finishInvitation = undefined; holdInvitation = false;
    devices = parameters.pending ? ["Sam’s iPhone", "Studio Android"].map((name, i) => ({ requestId: `phone-${i}`, name, status: "pending", createdAtMs: Date.now() })) : [];
    let invitation = 0;
    mockIPC(async (command, payload) => {
      calls(command, payload);
      if (command === "remote_status") return { running: !parameters.stopped, mode: "tailscale", origin: "https://fixture.tailnet.ts.net", port: 45829, pendingDevices: devices.filter(d => d.status === "pending").length, approvedDevices: 0, connectedSockets: 0 };
      if (command === "remote_list_devices") return devices.map(d => ({ ...d }));
      if (command === "remote_create_invitation") {
        if (holdInvitation) await new Promise<void>(resolve => { finishInvitation = resolve; });
        invitation += 1;
        return { invitation: String(invitation), code: invitation === 1 ? "ABC234" : "DEF567", url: `https://fixture.tailnet.ts.net/#/pair?invite=fixture-${invitation}`, expiresAtMs: Date.now() + (parameters.invitationDuration ?? 120_000) };
      }
      if (command === "remote_approve_device" && !parameters.approvalSucceeds) {
        await new Promise<void>(resolve => { finishApproval = resolve; });
        throw { kind: "conflict", message: "Fixture approval failed. Review the request and try again." };
      }
      if (["remote_approve_device", "remote_deny_device", "remote_revoke_device"].includes(command)) {
        const device = devices.find(d => d.requestId === (payload as { requestId: string }).requestId)!;
        device.status = command === "remote_approve_device" ? "approved" : command === "remote_revoke_device" ? "revoked" : "denied";
        return { ...device };
      }
      throw new Error(`Unexpected story IPC: ${command}`);
    });
    const scrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (options) { scrolls(options); scrollIntoView.call(this, options); };
    return () => {
      Element.prototype.scrollIntoView = scrollIntoView;
      clearMocks();
      if (tauri) Object.defineProperty(globalThis, "isTauri", tauri); else Reflect.deleteProperty(globalThis, "isTauri");
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}${hash}`);
    };
  },
} satisfies Meta<typeof Example>;
export default meta;
type Story = StoryObj<typeof meta>;

export const PairingFocus: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const create = canvas.getByRole("button", { name: "Create pairing code or link" });
    await waitFor(() => expect(create).toBeEnabled());
    await userEvent.click(create);
    const area = await canvas.findByRole("region", { name: "New pairing code and link" });
    await waitFor(() => expect(area).toHaveFocus());
    await expect(scrolls).toHaveBeenLastCalledWith({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    const box = area.querySelector(".remote-pairing-code")!;
    await expect(box.getBoundingClientRect().width).toBeLessThan(area.getBoundingClientRect().width);
    const statusPolls = calls.mock.calls.filter(([command]) => command === "remote_status").length;
    await userEvent.click(canvas.getByText("Use a pairing link"));
    const input = canvas.getByRole("textbox", { name: "Pairing link (expires in 2 minutes)" });
    await userEvent.click(input);
    await waitFor(() => expect(calls.mock.calls.filter(([command]) => command === "remote_status").length).toBeGreaterThan(statusPolls), { timeout: 4000 });
    await expect(input).toHaveFocus();
    await expect(scrolls).toHaveBeenCalledTimes(1);
    await userEvent.click(canvas.getByRole("button", { name: "Replace pairing code or link" }));
    await waitFor(() => expect(canvas.getByLabelText("Pairing code DEF 567")).toBeVisible());
    await expect(canvas.getByRole("region", { name: "New pairing code and link" })).toHaveFocus();
    await expect(scrolls).toHaveBeenCalledTimes(2);
    holdInvitation = true;
    await userEvent.click(canvas.getByRole("button", { name: "Replace pairing code or link" }));
    await waitFor(() => expect(finishInvitation).toBeDefined());
    await userEvent.click(canvas.getByRole("link", { name: "General" }));
    finishInvitation!();
    await waitFor(() => expect(canvasElement.querySelector<HTMLInputElement>(".remote-invite input")?.value).toContain("fixture-3"));
    await expect(scrolls).toHaveBeenCalledTimes(2);
    await userEvent.click(canvas.getByRole("link", { name: "Phone connection" }));
    await waitFor(() => expect(canvas.getByLabelText("Pairing code DEF 567")).toBeVisible());
    await expect(scrolls).toHaveBeenCalledTimes(2);
  },
};
export const BackgroundStatus: Story = {
  parameters: { settingsSection: "general", pending: true },
  play: async ({ canvasElement, parameters }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(calls).toHaveBeenCalledWith("remote_status", {}));
    if (!parameters.stopped) await waitFor(() => expect(calls).toHaveBeenCalledWith("remote_list_devices", {}));
    await expect(canvas.getByRole("region", { name: "General" })).toBeVisible();
    const phone = canvasElement.querySelector('[role="region"][aria-label="Phone connection"]')!;
    await expect(phone).not.toBeVisible();
    await expect(phone.querySelector('.remote-approval-notice')).toBeNull();
    await expect(phone.querySelector('.sr-only[role="status"]')).toHaveTextContent("");
    await expect(phone.contains(document.activeElement)).toBe(false);
    await expect(scrolls).not.toHaveBeenCalled();
    await expect(calls.mock.calls.every(([command]) => ["remote_status", "remote_list_devices"].includes(command))).toBe(true);
    for (const label of ["Themes", "Integrations", "Plugins", "Toolbar"]) {
      await expect(canvasElement.querySelector(`[role="region"][aria-label="${label}"]`)).toBeNull();
    }
    await userEvent.click(canvas.getByRole("link", { name: "Phone connection" }));
    await waitFor(() => expect(canvas.getByRole("button", { name: parameters.stopped ? "Start local service" : "Stop local service" })).toBeVisible());
    if (!parameters.stopped) await expect(canvas.getByRole("region", { name: "Pending requests (2)" })).toBeVisible();
    await expect(scrolls).not.toHaveBeenCalled();
    await userEvent.click(canvas.getByRole("link", { name: "General" }));
    await userEvent.click(canvas.getByRole("button", { name: "Leave Settings" }));
    await expect(canvas.getByText("Editor")).toBeVisible();
    const polls = calls.mock.calls.length;
    await new Promise(resolve => setTimeout(resolve, 2200));
    await expect(calls).toHaveBeenCalledTimes(polls);
  },
};
export const BackgroundStoppedStatus: Story = { parameters: { settingsSection: "general", stopped: true }, play: BackgroundStatus.play };
export const WaitingForApproval: Story = { parameters: { pending: true } };
export const UnifiedPairing: Story = {
  parameters: { pending: true, approvalSucceeds: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const pending = await canvas.findByRole("region", { name: "Pending requests (2)" });
    await userEvent.click(canvas.getByRole("button", { name: "Create pairing code or link" }));
    const invitation = await canvas.findByRole("region", { name: "New pairing code and link" });
    const pairing = canvas.getByRole("region", { name: "Pairing and phones" });
    await expect(pairing.contains(pending) && pairing.contains(invitation)).toBe(true);
    await expect(canvas.getAllByRole("button", { name: "Approve" })).toHaveLength(2);
    const groups = pairing.querySelector(".remote-device-groups")!;
    const invitationColumn = pairing.querySelector(".remote-pairing-invitation")!;
    const qr = within(invitation).getByRole("img");
    await expect(qr.getBoundingClientRect().width).toBe(160);
    await expect(invitationColumn.getBoundingClientRect().right).toBeLessThanOrEqual(groups.getBoundingClientRect().left);
    await expect(groups.getBoundingClientRect().width).toBeGreaterThan(invitationColumn.getBoundingClientRect().width);
    await expect(within(invitation).getByLabelText("Pairing code ABC 234")).toHaveTextContent("ABC234");
    await expect(pending.getBoundingClientRect().top).toBeLessThan(canvas.getByRole("tablist").getBoundingClientRect().top);
    const originalWidth = canvasElement.style.width;
    try {
      canvasElement.style.width = "360px";
      await waitFor(() => expect(invitationColumn.getBoundingClientRect().top).toBeGreaterThanOrEqual(groups.getBoundingClientRect().bottom));
      await expect(pending.compareDocumentPosition(invitation) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      await expect(pairing.scrollWidth).toBeLessThanOrEqual(pairing.clientWidth);
      await expect(within(pending).getAllByRole("button", { name: "Approve" })[0]).toBeVisible();
    } finally {
      canvasElement.style.width = originalWidth;
    }
    const approved = canvas.getByRole("region", { name: "Approved phones (0)" });
    await userEvent.click(within(pending).getAllByRole("button", { name: "Approve" })[0]);
    await waitFor(() => expect(within(approved).getByText("Sam’s iPhone")).toBeVisible());
    await expect(calls).toHaveBeenCalledWith("remote_approve_device", { requestId: "phone-0" });
    await userEvent.click(within(approved).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(within(approved).getByText("No phones are approved.")).toBeVisible());
    await expect(calls).toHaveBeenCalledWith("remote_revoke_device", { requestId: "phone-0" });
    await expect(invitation).toBeVisible();
  },
};
export const CopyPairing: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.getByRole("button", { name: "Create pairing code or link" })).toBeEnabled());
    await userEvent.click(canvas.getByRole("button", { name: "Create pairing code or link" }));
    const invitation = await canvas.findByRole("region", { name: "New pairing code and link" });
    const disclosure = within(invitation).getByText("Use a pairing link");
    await userEvent.click(disclosure);
    await expect(disclosure.parentElement).toHaveAttribute("open");
    disclosure.focus();
    await userEvent.tab();
    const input = within(invitation).getByRole("textbox") as HTMLInputElement;
    await expect(input).toHaveFocus();
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writeText = fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    try {
      await userEvent.click(within(invitation).getByRole("button", { name: "Copy code" }));
      await waitFor(() => expect(writeText).toHaveBeenLastCalledWith("ABC234"));
      await expect(within(invitation).queryByText("Code copied.")).toBeNull();
      await userEvent.click(within(invitation).getByRole("button", { name: "Copy link" }));
      await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(input.value));
      await expect(within(invitation).queryByText("Link copied.")).toBeNull();
      writeText.mockRejectedValueOnce(new Error("Clipboard unavailable"));
      await userEvent.click(within(invitation).getByRole("button", { name: "Copy link" }));
      await waitFor(() => expect(within(invitation).getByText("Could not copy automatically. Open “Use a pairing link” to select and copy it manually.")).toHaveAttribute("role", "status"));
      within(invitation).getByRole("button", { name: "Copy link" }).focus();
      await userEvent.tab({ shift: true });
      await expect(input).toHaveFocus();
      await expect(input.selectionStart).toBe(0);
      await expect(input.selectionEnd).toBe(input.value.length);
      await userEvent.click(disclosure);
      await expect(within(invitation).getByText("Could not copy automatically. Open “Use a pairing link” to select and copy it manually.")).toBeVisible();
      writeText.mockRejectedValueOnce(new Error("Clipboard unavailable"));
      await userEvent.click(within(invitation).getByRole("button", { name: "Copy code" }));
      await waitFor(() => expect(within(invitation).getByText("Could not copy automatically. Select the code above and copy it manually.")).toBeVisible());
      await expect(within(invitation).getByLabelText("Pairing code ABC 234")).toHaveTextContent("ABC234");
    } finally {
      if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard); else Reflect.deleteProperty(navigator, "clipboard");
    }
  },
};
export const InvitationExpiry: Story = {
  parameters: { pending: true, invitationDuration: 1500 },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.getByRole("button", { name: "Create pairing code or link" })).toBeEnabled());
    await userEvent.click(canvas.getByRole("button", { name: "Create pairing code or link" }));
    await expect(await canvas.findByRole("region", { name: "New pairing code and link" })).toBeVisible();
    await waitFor(() => expect(canvas.queryByRole("region", { name: "New pairing code and link" })).toBeNull(), { timeout: 4000 });
    await expect(canvas.queryByRole("button", { name: "Copy link" })).toBeNull();
    await expect(canvas.getByRole("region", { name: "Pending requests (2)" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Create pairing code or link" })).toBeEnabled();
  },
};
export const PendingApproval: Story = {
  parameters: { pending: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const pending = await canvas.findByRole("region", { name: "Pending requests (2)" });
    const first = within(pending).getAllByRole("listitem")[0];
    await expect(within(first).getByText("Sam’s iPhone")).toBeVisible();
    await expect(canvas.getByText(/Sam’s iPhone is requesting phone access/)).toHaveAttribute("aria-live", "polite");
    await expect(canvas.queryByRole("complementary", { name: "Phone approval" })).toBeNull();
    await expect(calls.mock.calls.some(([c]) => c === "remote_approve_device")).toBe(false);
    await userEvent.click(within(first).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(within(first).getByRole("button", { name: "Deny" })).toBeDisabled());
    await expect(canvas.getAllByRole("button", { name: "Approve" }).every(button => (button as HTMLButtonElement).disabled)).toBe(true);
    await expect(canvas.getByRole("button", { name: "Create pairing code or link" })).toBeDisabled();
    finishApproval!();
    await waitFor(() => expect(canvas.getByRole("alert")).toHaveTextContent("Fixture approval failed"));
    await userEvent.click(within(first).getByRole("button", { name: "Deny" }));
    await waitFor(() => expect(within(pending).queryByText("Sam’s iPhone")).toBeNull());
    await expect(within(pending).getByText("Studio Android")).toBeVisible();
    await expect(calls).toHaveBeenCalledWith("remote_deny_device", { requestId: "phone-0" });
    await userEvent.click(canvas.getByRole("link", { name: "General" }));
    await expect(pending).not.toBeVisible();
    const polls = calls.mock.calls.filter(([c]) => c === "remote_status").length;
    await waitFor(() => expect(calls.mock.calls.filter(([c]) => c === "remote_status").length).toBeGreaterThan(polls), { timeout: 4000 });
    await expect(canvas.queryByRole("complementary", { name: "Phone approval" })).toBeNull();
    await userEvent.click(canvas.getByRole("link", { name: "Phone connection" }));
    const returned = await canvas.findByRole("region", { name: "Pending requests (1)" });
    await userEvent.click(within(returned).getByRole("button", { name: "Deny" }));
    await waitFor(() => expect(canvas.getByText("No phones are waiting for approval.")).toBeVisible());
  },
};
