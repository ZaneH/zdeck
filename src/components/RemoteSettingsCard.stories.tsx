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
  return <main className="settings-view"><SettingsSections general={<p>General preferences</p>} integrations={<p>OBS</p>}
    plugins={<p>Plugins</p>} footer={<p>Toolbar</p>} phone={(active) => <RemoteSettingsCard active={active} />} /></main>;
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
    window.history.replaceState(null, "", "#/settings/phone");
    const tauri = Object.getOwnPropertyDescriptor(globalThis, "isTauri");
    Object.defineProperty(globalThis, "isTauri", { configurable: true, value: true });
    calls.mockClear(); scrolls.mockClear(); finishApproval = undefined; finishInvitation = undefined; holdInvitation = false;
    devices = parameters.pending ? ["Sam’s iPhone", "Studio Android"].map((name, i) => ({ requestId: `phone-${i}`, name, status: "pending", createdAtMs: Date.now() })) : [];
    let invitation = 0;
    mockIPC(async (command, payload) => {
      calls(command, payload);
      if (command === "remote_status") return { running: true, mode: "tailscale", origin: "https://fixture.tailnet.ts.net", port: 45829, pendingDevices: devices.filter(d => d.status === "pending").length, approvedDevices: 0, connectedSockets: 0 };
      if (command === "remote_list_devices") return devices.map(d => ({ ...d }));
      if (command === "remote_create_invitation") {
        if (holdInvitation) await new Promise<void>(resolve => { finishInvitation = resolve; });
        invitation += 1;
        return { invitation: String(invitation), code: invitation === 1 ? "ABC234" : "DEF567", url: `https://fixture.tailnet.ts.net/#/pair?invite=fixture-${invitation}`, expiresAtMs: Date.now() + 120_000 };
      }
      if (command === "remote_approve_device") {
        await new Promise<void>(resolve => { finishApproval = resolve; });
        throw { kind: "conflict", message: "Fixture approval failed. Review the request and try again." };
      }
      if (command === "remote_deny_device") {
        const device = devices.find(d => d.requestId === (payload as { requestId: string }).requestId)!;
        device.status = "denied";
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
    const input = canvas.getByRole("textbox", { name: "Pairing link (expires in 2 minutes)" });
    await userEvent.click(input);
    await waitFor(() => expect(calls.mock.calls.filter(([command]) => command === "remote_status").length).toBeGreaterThan(statusPolls), { timeout: 4000 });
    await expect(input).toHaveFocus();
    await expect(scrolls).toHaveBeenCalledTimes(1);
    await userEvent.click(canvas.getByRole("button", { name: "Replace pairing code or link" }));
    await waitFor(() => expect(canvas.getByText("DEF567")).toBeVisible());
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
    await waitFor(() => expect(canvas.getByText("DEF567")).toBeVisible());
    await expect(scrolls).toHaveBeenCalledTimes(2);
  },
};
export const WaitingForApproval: Story = { parameters: { pending: true } };
export const PendingApproval: Story = {
  parameters: { pending: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const notice = await canvas.findByRole("complementary", { name: "Phone approval" });
    await expect(within(notice).getByText("Sam’s iPhone")).toBeVisible();
    await expect(canvas.getByText(/Sam’s iPhone is requesting phone access/)).toHaveAttribute("aria-live", "polite");
    window.scrollTo(0, document.body.scrollHeight);
    await expect(notice.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
    await expect(notice.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight);
    await expect(calls.mock.calls.some(([c]) => c === "remote_approve_device")).toBe(false);
    await userEvent.click(within(notice).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(within(notice).getByRole("button", { name: "Deny" })).toBeDisabled());
    await expect(canvas.getAllByRole("button", { name: "Approve" }).every(button => (button as HTMLButtonElement).disabled)).toBe(true);
    finishApproval!();
    await waitFor(() => expect(within(notice).getByRole("alert")).toHaveTextContent("Fixture approval failed"));
    await userEvent.click(within(notice).getByRole("button", { name: "Deny" }));
    await waitFor(() => expect(within(notice).getByText("Studio Android")).toBeVisible());
    await expect(calls).toHaveBeenCalledWith("remote_deny_device", { requestId: "phone-0" });
    await userEvent.click(canvas.getByRole("link", { name: "General" }));
    await waitFor(() => expect(canvas.queryByRole("complementary", { name: "Phone approval" })).toBeNull());
    const polls = calls.mock.calls.filter(([c]) => c === "remote_status").length;
    await waitFor(() => expect(calls.mock.calls.filter(([c]) => c === "remote_status").length).toBeGreaterThan(polls), { timeout: 4000 });
    await expect(canvas.queryByRole("complementary", { name: "Phone approval" })).toBeNull();
    await userEvent.click(canvas.getByRole("link", { name: "Phone connection" }));
    const returned = await canvas.findByRole("complementary", { name: "Phone approval" });
    await userEvent.click(within(returned).getByRole("button", { name: "Deny" }));
    await waitFor(() => expect(canvas.queryByRole("complementary", { name: "Phone approval" })).toBeNull());
  },
};
