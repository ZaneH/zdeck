import { describe, expect, it } from "vitest";
import { createDefaultDeck, updateControl } from "../src/lib/deck";
import spotifyManifest from "../plugins/spotify/manifest.json";
import {
  buildCommandPayload,
  parseCommandResult,
  parseInvitation,
  parseSnapshot,
  readPairFragment,
  RemotePhoneConnection,
  validateDeviceName,
} from "../src/lib/remotePhone";
import { loadPhoneSignedOut } from "../src/lib/phonePreferences";
import type {
  RemoteFetch,
  RemotePhoneDeps,
  RemoteResponse,
  RemoteWebSocket,
} from "../src/lib/remotePhone";
import type { Deck, PluginControl, StorageLike } from "../src/lib/types";

const ORIGIN = "https://host.ts.net";
const EVENTS_URL = "wss://host.ts.net/api/v1/events";
const TOKEN = "a".repeat(64);

function memoryStorage(): StorageLike & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
  };
}

function jsonResponse(status: number, body: unknown): RemoteResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function snapshotBody(revision: number, deck: Deck): Record<string, unknown> {
  return { type: "snapshot", protocolVersion: 1, revision, deck };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
}

function createTestClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimer(fn: () => void, ms: number): number {
      const id = nextId;
      nextId += 1;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimer(id: number): void {
      timers.delete(id);
    },
    async advance(ms: number): Promise<void> {
      now += ms;
      let ran = true;
      while (ran) {
        ran = false;
        for (const [id, timer] of [...timers]) {
          if (timer.at <= now) {
            timers.delete(id);
            timer.fn();
            ran = true;
          }
        }
        await flush();
      }
      await flush();
    },
  };
}

class FakeSocket implements RemoteWebSocket {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  closed = false;

  close(): void {
    this.closed = true;
  }

  emit(data: unknown): void {
    this.onmessage?.({ data: typeof data === "string" ? data : JSON.stringify(data) });
  }

  drop(): void {
    this.onclose?.();
  }
}

type Handler = (path: string, init: RequestInit) => RemoteResponse | Promise<RemoteResponse>;

function createHarness(handler: Handler) {
  const calls: Array<{ path: string; init: RequestInit }> = [];
  const fetchImpl: RemoteFetch = async (path, init) => {
    calls.push({ path, init });
    return handler(path, init);
  };
  const clock = createTestClock();
  const sockets: FakeSocket[] = [];
  let idCount = 0;
  const deps: RemotePhoneDeps = {
    origin: ORIGIN,
    eventsUrl: EVENTS_URL,
    fetch: fetchImpl,
    createWebSocket: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    isVisible: () => true,
    randomId: () => `cmd_${(idCount += 1)}`,
  };
  return { deps, sockets, clock, calls };
}

const sampleDeck = createDefaultDeck();

it("routes remote numeric and boolean presentation targets using the authenticated registry, never phone args", async () => {
  const deck = createDefaultDeck();
  const numeric: PluginControl = { id: "level", label: "Level", action: "plugin", pluginId: "power", pluginAction: "level", pluginArgs: { amount: 50 }, presentation: "slider" };
  const toggle: PluginControl = { id: "power", label: "Power", action: "plugin", pluginId: "power", pluginAction: "power", pluginArgs: { enabled: false }, presentation: "toggle-button" };
  deck.pages[0].sections[0].controls.push(numeric, toggle);
  const plugins = { power: { status: "connected", lastError: null, state: { enabled: false }, manifest: {
    id: "power", version: "1.0.0", protocolVersion: 1, actions: [
      { id: "level", title: "Level", config: { amount: { type: "integer", minimum: -20, maximum: 200, control: { step: 5 } } } },
      { id: "power", title: "Power", config: { enabled: { type: "boolean", control: { stateKey: "enabled" } } } },
    ],
  } } };
  const payload = { ...snapshotBody(3, deck), plugins };
  const harness = createHarness((path, init) => {
    if (path === "/api/v1/pair/status") return jsonResponse(200, { requestId: "r1", status: "approved" });
    if (path === "/api/v1/state") return jsonResponse(200, payload);
    if (path === "/api/v1/commands") return jsonResponse(200, { id: JSON.parse(String(init.body)).id, state: "confirmed", message: "Confirmed" });
    return jsonResponse(404, {});
  });
  const connection = new RemotePhoneConnection(harness.deps); connection.start();
  for (let i = 0; i < 3; i++) await flush();
  expect(connection.getSnapshot().phase).toBe("connecting");
  harness.sockets[0].emit(payload); await flush();
  expect(connection.getSnapshot().plugins).toEqual(plugins);
  connection.pressControl(numeric); connection.commitVolume(numeric, 51); connection.commitVolume(toggle, 2); await flush();
  expect(harness.calls.filter((c) => c.path === "/api/v1/commands")).toHaveLength(0);
  connection.commitVolume(numeric, 175);
  for (let i = 0; i < 3; i++) await flush();
  harness.sockets.at(-1)!.emit(payload); await flush();
  connection.commitVolume(toggle, 1);
  for (let i = 0; i < 3; i++) await flush();
  const commands = harness.calls.filter((c) => c.path === "/api/v1/commands").map((c) => JSON.parse(String(c.init.body)));
  expect(commands).toEqual([{ id: "cmd_1", revision: 3, controlId: "level", value: 175 }, { id: "cmd_2", revision: 3, controlId: "power", value: 1 }]);
  connection.stop();
});

it("round-trips an existing Spotify button as a slider and sends a remote scalar target with the actual manifest", async () => {
  let deck = createDefaultDeck();
  const button: PluginControl = { id: "spotify-volume", label: "Spotify volume", action: "plugin", pluginId: "spotify", pluginAction: "set-volume", pluginArgs: { volume: 50 } };
  deck.pages[0].sections[0].controls.push(button);
  deck = JSON.parse(JSON.stringify(updateControl(deck, deck.pages[0].id, button.id, { presentation: "slider" })));
  const control = deck.pages[0].sections[0].controls.at(-1)!;
  const payload = { ...snapshotBody(3, deck), plugins: { spotify: { status: "connected", lastError: null, state: null, manifest: spotifyManifest } } };
  const harness = createHarness((path, init) => {
    if (path === "/api/v1/pair/status") return jsonResponse(200, { requestId: "r1", status: "approved" });
    if (path === "/api/v1/state") return jsonResponse(200, payload);
    if (path === "/api/v1/commands") return jsonResponse(200, { id: JSON.parse(String(init.body)).id, state: "confirmed" });
    return jsonResponse(404, {});
  });
  const connection = new RemotePhoneConnection(harness.deps);
  connection.start();
  for (let i = 0; i < 3; i++) await flush();
  harness.sockets[0].emit(payload); await flush();
  expect(connection.getSnapshot().phase).toBe("active");
  connection.commitVolume(control, 73);
  for (let i = 0; i < 3; i++) await flush();
  expect(harness.calls.filter(c => c.path === "/api/v1/commands").map(c => JSON.parse(String(c.init.body))))
    .toEqual([{ id: "cmd_1", revision: 3, controlId: button.id, value: 73 }]);
  expect(control).toMatchObject({ presentation: "slider", pluginArgs: { volume: 50 } });
  connection.stop();
});

it("refreshes saved read-only values by GET without creating or replaying commands", async () => {
  const deck = createDefaultDeck();
  const value: PluginControl = { id: "reading", label: "Temperature", action: "plugin", pluginId: "fixture", pluginAction: "temperature", pluginArgs: { entity: 7 }, presentation: "value" };
  deck.pages[0].sections[0].controls.push(value);
  const payload = snapshotBody(3, deck);
  const harness = createHarness((path, init) => {
    if (path === "/api/v1/pair/status") return jsonResponse(200, { requestId: "r1", status: "approved" });
    if (path === "/api/v1/state") return jsonResponse(200, payload);
    if (path === "/api/v1/readings/reading") { expect(init.method).toBe("GET"); return jsonResponse(200, payload); }
    throw new Error("No command request is allowed");
  });
  const connection = new RemotePhoneConnection(harness.deps); connection.start();
  for (let i = 0; i < 3; i++) await flush();
  harness.sockets[0].emit(payload); await flush();
  connection.pressControl(value); connection.commitVolume(value, 1);
  await connection.refreshValue(value.id);
  expect(harness.calls.filter((c) => c.path === "/api/v1/readings/reading")).toHaveLength(1);
  expect(harness.calls.filter((c) => c.path === "/api/v1/commands")).toHaveLength(0);
  connection.onHidden();
  await connection.refreshValue(value.id);
  expect(harness.calls.filter((c) => c.path === "/api/v1/readings/reading")).toHaveLength(1);
  connection.stop();
});

function makeStandardHarness(command?: Handler) {
  let statusCalls = 0;
  const harness = createHarness((path, init) => {
    if (path === "/api/v1/pair/status") {
      statusCalls += 1;
      if (statusCalls === 1) return jsonResponse(401, { error: "no cookie" });
      return jsonResponse(200, { requestId: "r1", status: "approved" });
    }
    if (path === "/api/v1/pair") return jsonResponse(200, { requestId: "r1", status: "pending" });
    if (path === "/api/v1/state") {
      return jsonResponse(200, { protocolVersion: 1, revision: 3, deck: sampleDeck });
    }
    if (path === "/api/v1/commands" && command) return command(path, init);
    return jsonResponse(404, { error: "nope" });
  });
  return harness;
}

async function driveToActive(command?: Handler, storage?: StorageLike | null): Promise<{
  connection: RemotePhoneConnection;
  sockets: FakeSocket[];
  clock: ReturnType<typeof createTestClock>;
  calls: Array<{ path: string; init: RequestInit }>;
}> {
  const harness = makeStandardHarness(command);
  if (storage !== undefined) harness.deps.storage = storage;
  const connection = new RemotePhoneConnection(harness.deps);
  connection.start();
  await flush();
  await connection.submitPairing(TOKEN, "My phone");
  await flush();
  await harness.clock.advance(2000);
  harness.sockets[0].emit(snapshotBody(3, sampleDeck));
  await flush();
  expect(connection.getSnapshot().phase).toBe("active");
  return { connection, ...harness };
}

describe("saved plugin phone buttons", () => {
  it("accepts canonical plugin snapshots but never legacy phone snapshots", () => {
    expect(parseSnapshot(snapshotBody(3, { ...sampleDeck, version: 1 } as unknown as Deck))).toBeNull();
  });

  it("sends only the saved control ID, rejects plugin slider values and arbitrary argument overrides", async () => {
    const { connection, sockets, calls } = await driveToActive((_, init) => jsonResponse(200, {
      id: JSON.parse(String(init.body)).id, state: "confirmed", message: "Command completed.",
    }));
    const control: PluginControl = { id: "spotify-volume", label: "Spotify volume", action: "plugin",
      pluginId: "spotify", pluginAction: "set-volume", pluginArgs: { volume: 50 } };
    const deck = structuredClone(sampleDeck);
    deck.pages[0].sections[0].controls.push(control);
    sockets[0].emit(snapshotBody(4, deck));
    await flush();
    connection.commitVolume(control, 90);
    connection.commitVolume({ id: control.id, label: "Forged", action: "volume", volume: 90 }, 90);
    await flush();
    expect(calls.filter((call) => call.path === "/api/v1/commands")).toHaveLength(0);
    connection.pressControl({ ...control, pluginArgs: { volume: 99 } });
    await flush();
    const commands = calls.filter((call) => call.path === "/api/v1/commands");
    expect(commands).toHaveLength(1);
    expect(JSON.parse(String(commands[0].init.body))).toEqual({ id: expect.any(String), revision: 4, controlId: control.id });
    expect(() => buildCommandPayload("r1", 4, control.id, { volume: 99 } as unknown as number)).toThrow();
    connection.stop();
  });
});

describe("invitation parsing", () => {
  it("accepts the exact token and a same-origin HTTPS root pairing link", () => {
    expect(parseInvitation(TOKEN, ORIGIN)).toBe(TOKEN);
    expect(parseInvitation(`  ${TOKEN}  `, ORIGIN)).toBe(TOKEN);
    expect(parseInvitation(`https://host.ts.net/#/pair?invite=${TOKEN}`, ORIGIN)).toBe(TOKEN);
    expect(parseInvitation(`#/pair?invite=${TOKEN}`, ORIGIN)).toBe(TOKEN);
  });

  it("accepts a trimmed six-character code case-insensitively", () => {
    expect(parseInvitation("234567", ORIGIN)).toBe("234567");
    expect(parseInvitation("  ab2cde  ", ORIGIN)).toBe("AB2CDE");
    expect(parseInvitation("AbCdEf", ORIGIN)).toBe("ABCDEF");
    expect(parseInvitation("AB2 CDE", ORIGIN)).toBe("AB2CDE");
    expect(parseInvitation(" ab2\u00a0cde ", ORIGIN)).toBe("AB2CDE");
    expect(parseInvitation(`https://host.ts.net/#/pair?invite=${TOKEN.slice(0, 32)} ${TOKEN.slice(32)}`, ORIGIN)).toBeNull();
    expect(parseInvitation("ABCDE", ORIGIN)).toBeNull();
    expect(parseInvitation("ABCDEFG", ORIGIN)).toBeNull();
    expect(parseInvitation("ABCDEI", ORIGIN)).toBeNull();
    expect(parseInvitation("ABCDE0", ORIGIN)).toBeNull();
    expect(parseInvitation("ABCDE1", ORIGIN)).toBeNull();
    expect(parseInvitation("ABCDEO", ORIGIN)).toBeNull();
  });

  it("rejects foreign origins, credentials, query strings, paths, http, and malformed tokens", () => {
    expect(parseInvitation(`https://evil.ts.net/#/pair?invite=${TOKEN}`, ORIGIN)).toBeNull();
    expect(parseInvitation(`https://user:pass@host.ts.net/#/pair?invite=${TOKEN}`, ORIGIN)).toBeNull();
    expect(parseInvitation(`https://host.ts.net/?x=1#/pair?invite=${TOKEN}`, ORIGIN)).toBeNull();
    expect(parseInvitation(`https://host.ts.net/some/path#/pair?invite=${TOKEN}`, ORIGIN)).toBeNull();
    expect(parseInvitation(`http://host.ts.net/#/pair?invite=${TOKEN}`, ORIGIN)).toBeNull();
    expect(parseInvitation(`#/pair?invite=${TOKEN}&extra=1`, ORIGIN)).toBeNull();
    expect(parseInvitation(`#/pair?invite=${TOKEN.toUpperCase()}`, ORIGIN)).toBeNull();
    expect(parseInvitation("b".repeat(63), ORIGIN)).toBeNull();
    expect(parseInvitation("b".repeat(65), ORIGIN)).toBeNull();
    expect(parseInvitation("z".repeat(64), ORIGIN)).toBeNull();
    expect(parseInvitation("not a link", ORIGIN)).toBeNull();
  });

  it("marks only #/pair fragments for removal", () => {
    expect(readPairFragment(`#/pair?invite=${TOKEN}`, ORIGIN)).toEqual({
      invite: TOKEN,
      clear: true,
    });
    expect(readPairFragment("#/pair?invite=bad", ORIGIN)).toEqual({
      invite: null,
      clear: true,
    });
    expect(readPairFragment("#/phone", ORIGIN)).toEqual({ invite: null, clear: false });
    expect(readPairFragment("", ORIGIN)).toEqual({ invite: null, clear: false });
  });
});

describe("device name validation", () => {
  it("accepts blank-free names within 64 UTF-8 bytes", () => {
    expect(validateDeviceName("My phone")).toBeNull();
    expect(validateDeviceName("a".repeat(64))).toBeNull();
    expect(validateDeviceName("é".repeat(32))).toBeNull();
  });

  it("rejects blank, control characters, and names over 64 bytes", () => {
    expect(validateDeviceName("   ")).not.toBeNull();
    expect(validateDeviceName("bad\u0007name")).not.toBeNull();
    expect(validateDeviceName("Phone\n")).not.toBeNull();
    expect(validateDeviceName("a".repeat(65))).not.toBeNull();
    expect(validateDeviceName("é".repeat(33))).not.toBeNull();
  });
});

const themeChoices = (option: string) => ({ values: { [`third-party@1.0.0#${"a".repeat(64)}`]: { appearance: option } }, appAppearance: "dark" as const });
it("updates generic phone settings at the same deck revision", async () => {
  const initial = { ...snapshotBody(3, sampleDeck), themeSettings: themeChoices("dark") };
  const harness = createHarness(path => {
    if (path === "/api/v1/pair/status") return jsonResponse(200, { requestId: "r1", status: "approved" });
    if (path === "/api/v1/state") return jsonResponse(200, initial);
    return jsonResponse(404, {});
  });
  const connection = new RemotePhoneConnection(harness.deps);
  connection.start();
  for (let i = 0; i < 3; i++) await flush();
  expect(connection.getSnapshot().themeSettings).toEqual(themeChoices("dark"));
  harness.sockets[0].emit({ ...initial, themeSettings: themeChoices("light") });
  await flush();
  expect(connection.getSnapshot().themeSettings).toEqual(themeChoices("light"));
  expect(connection.getSnapshot().revision).toBe(3);
  harness.sockets[0].emit(initial);
  await flush();
  expect(connection.getSnapshot().themeSettings).toEqual(themeChoices("dark"));
  harness.sockets[0].emit(snapshotBody(3, sampleDeck));
  await flush();
  expect(connection.getSnapshot().themeSettings).toEqual({ values: {}, appAppearance: "dark" });
  connection.stop();
});

describe("protocol validation", () => {
  it("accepts bounded generic settings and fails closed on malformed values", () => {
    expect(parseSnapshot({ ...snapshotBody(3, sampleDeck), themeSettings: themeChoices("dark") })?.themeSettings).toEqual(themeChoices("dark"));
    for (const themeSettings of [null, "system", {}, 1, { values: {}, appAppearance: "match" }, { values: { "builtin:subway": { appearance: "url(https://bad)" } }, appAppearance: "dark" }]) {
      expect(parseSnapshot({ ...snapshotBody(3, sampleDeck), themeSettings })).toBeNull();
    }
    expect(parseSnapshot(snapshotBody(3, sampleDeck))?.themeSettings).toBeUndefined();
  });
  it("accepts only protocol v1 with a safe positive revision and a real deck", () => {
    expect(parseSnapshot(snapshotBody(3, sampleDeck))).toEqual({ revision: 3, deck: sampleDeck });
    expect(parseSnapshot({ protocolVersion: 1, revision: 3, deck: sampleDeck })?.revision).toBe(3);
    expect(parseSnapshot({ ...snapshotBody(3, sampleDeck), protocolVersion: 2 })).toBeNull();
    expect(parseSnapshot({ ...snapshotBody(3, sampleDeck), type: "other" })).toBeNull();
    expect(parseSnapshot({ ...snapshotBody(3, sampleDeck), revision: 0 })).toBeNull();
    expect(parseSnapshot({ ...snapshotBody(3, sampleDeck), revision: -1 })).toBeNull();
    expect(parseSnapshot({ ...snapshotBody(3, sampleDeck), revision: 1.5 })).toBeNull();
    expect(parseSnapshot({ ...snapshotBody(3, sampleDeck), revision: Number.MAX_SAFE_INTEGER + 1 })).toBeNull();
    expect(parseSnapshot(snapshotBody(3, { ...sampleDeck, pages: [] }))).toBeNull();
    expect(parseSnapshot("nope")).toBeNull();
    const glass = { ...sampleDeck, theme: "glass" as const };
    expect(parseSnapshot(snapshotBody(3, glass))).toEqual({ revision: 3, deck: glass });
    const terminal = { ...sampleDeck, theme: "terminal" as const };
    expect(parseSnapshot(snapshotBody(3, terminal))).toEqual({ revision: 3, deck: terminal });
    const macintosh = { ...sampleDeck, theme: "macintosh" as const };
    expect(parseSnapshot(snapshotBody(3, macintosh))).toEqual({ revision: 3, deck: macintosh });
    const subway = { ...sampleDeck, theme: "subway" as const };
    expect(parseSnapshot(snapshotBody(3, subway))).toEqual({ revision: 3, deck: subway });
    expect(parseSnapshot(snapshotBody(3, { ...sampleDeck, theme: "midnight" as never }))).toBeNull();
  });

  it("validates typed command results and sanitizes their messages", () => {
    expect(parseCommandResult({ state: "confirmed", message: "Action confirmed." })).toEqual({
      state: "confirmed",
      message: "Action confirmed.",
    });
    expect(parseCommandResult({ state: "unknown" })?.message).toBeTruthy();
    expect(parseCommandResult({ state: "bogus", message: "x" })).toBeNull();
    const stopped = { state: "unknown", code: "workflow_stopped", observed: { workflowStep: 3 }, message: "private diagnostic" };
    expect(parseCommandResult(stopped)).toMatchObject({ state: "unknown", message: expect.stringContaining("step 3") });
    expect(JSON.stringify(parseCommandResult(stopped))).not.toContain("private diagnostic");
    for (const workflowStep of [0, 65, null, "3"]) expect(parseCommandResult({ ...stopped, observed: { workflowStep } })).toBeNull();
    expect(parseCommandResult({ ...stopped, state: "confirmed" })).toBeNull();
    expect(parseCommandResult({ state: "failed", message: "line\u0000one" })?.message).toBe("line one");
  });
});

describe("command payloads", () => {
  it("sends only id, revision, controlId, and a bounded scalar target", () => {
    expect(buildCommandPayload("cmd_1", 12, "ctl_live")).toEqual({
      id: "cmd_1",
      revision: 12,
      controlId: "ctl_live",
    });
    const volume = buildCommandPayload("cmd_2", 12, "ctl_vol", 42.5);
    expect(volume).toEqual({ id: "cmd_2", revision: 12, controlId: "ctl_vol", value: 42.5 });
    for (const value of [Number.MAX_SAFE_INTEGER + 1, -Number.MAX_SAFE_INTEGER - 1, NaN, Infinity]) {
      expect(() => buildCommandPayload("cmd_3", 12, "ctl_vol", value)).toThrow();
    }
    for (const payload of [volume, buildCommandPayload("cmd_4", 1, "x")]) {
      expect(payload).not.toHaveProperty("action");
      expect(payload).not.toHaveProperty("scene");
      expect(payload).not.toHaveProperty("kind");
    }
  });
});

describe("connection lifecycle", () => {
  it("resumes quietly on 401 and pairs only on explicit submission", async () => {
    let statusCalls = 0;
    const { deps, calls } = createHarness((path) => {
      if (path === "/api/v1/pair/status") {
        statusCalls += 1;
        return jsonResponse(401, { error: "no cookie" });
      }
      if (path === "/api/v1/pair") return jsonResponse(200, { requestId: "r1", status: "pending" });
      return jsonResponse(404, { error: "nope" });
    });
    const connection = new RemotePhoneConnection(deps);
    connection.start();
    await flush();
    expect(statusCalls).toBe(1);
    expect(connection.getSnapshot().phase).toBe("unpaired");
    expect(connection.getSnapshot().pairingError).toBeNull();
    expect(calls.filter((call) => call.path === "/api/v1/pair").length).toBe(0);

    await connection.submitPairing(TOKEN, "My phone");
    await flush();
    expect(connection.getSnapshot().phase).toBe("pending");
    const pairCall = calls.find((call) => call.path === "/api/v1/pair");
    expect(pairCall?.init.credentials).toBe("same-origin");
    expect(pairCall?.init.cache).toBe("no-store");
    expect(pairCall?.init.body).toBe(JSON.stringify({ invitation: TOKEN, name: "My phone" }));
  });

  it.each(["  ab2cde  ", "  ab2 cde  "])("normalizes pairing code %j before posting it", async (code) => {
    const { deps, calls } = createHarness((path) => {
      if (path === "/api/v1/pair/status") return jsonResponse(401, { error: "no cookie" });
      if (path === "/api/v1/pair") return jsonResponse(200, { requestId: "r1", status: "pending" });
      return jsonResponse(404, { error: "nope" });
    });
    const connection = new RemotePhoneConnection(deps);
    connection.start();
    await flush();

    await connection.submitPairing(code, "My phone");
    await flush();
    const pairCall = calls.find((call) => call.path === "/api/v1/pair");
    expect(pairCall?.init.body).toBe(JSON.stringify({ invitation: "AB2CDE", name: "My phone" }));
    connection.stop();
  });

  it("resumes a remembered approved cookie without an invitation or pairing POST", async () => {
    const harness = createHarness((path) => {
      if (path === "/api/v1/pair/status") return jsonResponse(200, { requestId: "remembered", status: "approved" });
      if (path === "/api/v1/state") return jsonResponse(200, { protocolVersion: 1, revision: 3, deck: sampleDeck });
      return jsonResponse(404, { error: "unexpected request" });
    });
    const connection = new RemotePhoneConnection(harness.deps);
    connection.start();
    await flush();
    expect(connection.getSnapshot().phase).toBe("connecting");
    await flush(); // Resume status is followed by a separate authenticated state read.
    expect(harness.sockets).toHaveLength(1);
    harness.sockets[0].emit(snapshotBody(3, sampleDeck));
    await flush();
    expect(connection.getSnapshot().phase).toBe("active");
    expect(harness.calls.some((call) => call.path === "/api/v1/pair")).toBe(false);
    expect(harness.calls.every((call) => call.init.credentials === "same-origin")).toBe(true);
    connection.stop();
  });

  it("captures an invite without sending any request until submission", async () => {
    const { deps, calls } = makeStandardHarness();
    const connection = new RemotePhoneConnection(deps);
    connection.adoptInvitation(TOKEN);
    await flush();
    expect(connection.getSnapshot().phase).toBe("unpaired");
    expect(connection.getSnapshot().invite).toBe(TOKEN);
    expect(calls.length).toBe(0);
  });

  it("polls to approval, authenticates, and only then enables actions on a valid snapshot", async () => {
    const harness = makeStandardHarness();
    const connection = new RemotePhoneConnection(harness.deps);
    connection.start();
    await flush();
    await connection.submitPairing(TOKEN, "My phone");
    await flush();
    expect(connection.getSnapshot().phase).toBe("pending");

    await harness.clock.advance(2000);
    expect(connection.getSnapshot().phase).toBe("connecting");
    expect(harness.sockets.length).toBe(1);
    expect(connection.getSnapshot().revision).toBe(3);
    expect(connection.getSnapshot().deck).toEqual(sampleDeck);
    expect(connection.getSnapshot().phase).not.toBe("active");

    harness.sockets[0].emit(snapshotBody(3, sampleDeck));
    await flush();
    expect(connection.getSnapshot().phase).toBe("active");
    expect(connection.getSnapshot().deck).toEqual(sampleDeck);
  });

  it("stops at denied and requires a fresh invitation", async () => {
    let statusCalls = 0;
    const { deps, clock } = createHarness((path) => {
      if (path === "/api/v1/pair/status") {
        statusCalls += 1;
        if (statusCalls === 1) return jsonResponse(401, { error: "no cookie" });
        return jsonResponse(200, { requestId: "r1", status: "denied" });
      }
      if (path === "/api/v1/pair") return jsonResponse(200, { requestId: "r1", status: "pending" });
      return jsonResponse(404, { error: "nope" });
    });
    const connection = new RemotePhoneConnection(deps);
    connection.start();
    await flush();
    await connection.submitPairing(TOKEN, "My phone");
    await flush();
    await clock.advance(2000);
    expect(connection.getSnapshot().phase).toBe("denied");
    expect(connection.getSnapshot().invite).toBeNull();
  });

  it("sends one exact command and never retries a lost reply", async () => {
    let commandCalls = 0;
    const { connection, calls } = await driveToActive(() => {
      commandCalls += 1;
      throw new Error("network lost");
    });
    const control = sampleDeck.pages[0].sections[0].controls[0];
    connection.pressControl(control);
    await flush();
    expect(commandCalls).toBe(1);
    expect(connection.getSnapshot().result?.state).toBe("unknown");
    expect(connection.getSnapshot().resultKind).toBe("unknown");
    const posted = calls.filter((call) => call.path === "/api/v1/commands");
    expect(posted.length).toBe(1);
    expect(posted[0].init.body).toBe(
      JSON.stringify({ id: "cmd_1", revision: 3, controlId: control.id }),
    );
  });

  it("coalesces busy numeric gestures but never replays after uncertainty", async () => {
    for (const confirmed of [true, false]) {
      let finish!: (response: RemoteResponse) => void;
      let count = 0;
      const { connection, calls } = await driveToActive((_path, init) => {
        count++;
        if (count === 1) return new Promise<RemoteResponse>((resolve) => { finish = resolve; });
        return jsonResponse(200, { id: JSON.parse(String(init.body)).id, state: "confirmed", message: "Confirmed" });
      });
      const volume = sampleDeck.pages[1].sections[0].controls.find((c) => c.action === "volume")!;
      connection.commitVolume(volume, 20);
      connection.commitVolume(volume, 60);
      connection.commitVolume(volume, 90);
      expect(calls.filter((c) => c.path === "/api/v1/commands")).toHaveLength(1);
      const first = calls.find((c) => c.path === "/api/v1/commands")!;
      finish(jsonResponse(200, { id: JSON.parse(String(first.init.body)).id, state: confirmed ? "confirmed" : "unknown", message: "Inspect before retrying" }));
      await flush(); await flush();
      const posted = calls.filter((c) => c.path === "/api/v1/commands").map((c) => JSON.parse(String(c.init.body)));
      expect(posted.map((c) => c.value)).toEqual(confirmed ? [20, 90] : [20]);
      if (confirmed) expect(posted[0].id).not.toBe(posted[1].id);
      else expect(connection.getSnapshot().warning).toBeTruthy();
      connection.stop();
    }
  });
  it("sends a volume target only through commitVolume", async () => {
    const { connection, calls } = await driveToActive((_path, init) => {
      return jsonResponse(200, { id: JSON.parse(String(init.body)).id, state: "confirmed", message: "Action confirmed." });
    });
    const volume = sampleDeck.pages[1].sections[0].controls[0];
    expect(volume.action).toBe("volume");
    connection.pressControl(volume);
    await flush();
    expect(calls.filter((call) => call.path === "/api/v1/commands").length).toBe(0);

    connection.commitVolume(volume, 73);
    await flush();
    const posted = calls.filter((call) => call.path === "/api/v1/commands");
    expect(posted.length).toBe(1);
    expect(posted[0].init.body).toBe(
      JSON.stringify({ id: "cmd_1", revision: 3, controlId: volume.id, value: 73 }),
    );
    expect(connection.getSnapshot().result?.state).toBe("confirmed");
  });

  it("resyncs without mutation on a stale-revision conflict", async () => {
    const { connection, sockets, calls } = await driveToActive(() =>
      jsonResponse(409, { error: "stale" }),
    );
    connection.pressControl(sampleDeck.pages[0].sections[0].controls[0]);
    await flush();
    expect(calls.filter((call) => call.path === "/api/v1/commands").length).toBe(1);
    expect(connection.getSnapshot().resultKind).toBe("info");
    expect(connection.getSnapshot().phase).toBe("connecting");
    await flush();
    expect(sockets.length).toBe(2);
  });

  it("disables actions while hidden and ignores stale socket callbacks", async () => {
    const { connection, sockets } = await driveToActive();
    connection.onHidden();
    expect(connection.getSnapshot().phase).toBe("disconnected");

    sockets[0].emit(snapshotBody(9, sampleDeck));
    expect(connection.getSnapshot().phase).toBe("disconnected");
    expect(connection.getSnapshot().revision).toBe(3);

    connection.onVisible();
    await flush();
    expect(connection.getSnapshot().phase).toBe("connecting");
    expect(sockets.length).toBe(2);
    sockets[1].emit(snapshotBody(4, sampleDeck));
    await flush();
    expect(connection.getSnapshot().phase).toBe("active");
    expect(connection.getSnapshot().revision).toBe(4);
  });

  it("ignores a stale revision and fails closed on an invalid snapshot", async () => {
    const { connection, sockets } = await driveToActive();
    sockets[0].emit(snapshotBody(2, sampleDeck));
    expect(connection.getSnapshot().revision).toBe(3);
    expect(connection.getSnapshot().phase).toBe("active");

    sockets[0].emit({ type: "snapshot", protocolVersion: 2, revision: 5, deck: sampleDeck });
    expect(connection.getSnapshot().phase).toBe("disconnected");
  });

  it("fails closed on an oversized socket message", async () => {
    const { connection, sockets } = await driveToActive();
    sockets[0].emit("x".repeat(512 * 1024 + 1));
    expect(connection.getSnapshot().phase).toBe("disconnected");
  });

  it("cancel ignores a late pairing body instead of reviving pending approval", async () => {
    const { deps, clock, calls } = makeStandardHarness();
    let finishBody!: (body: unknown) => void;
    const body = new Promise<unknown>((resolve) => { finishBody = resolve; });
    const fetch = deps.fetch;
    deps.fetch = async (path, init) => path === '/api/v1/pair'
      ? { ok: true, status: 200, json: () => body }
      : fetch(path, init);
    const connection = new RemotePhoneConnection(deps);
    connection.adoptInvitation(TOKEN);
    const pairing = connection.submitPairing(TOKEN, 'Phone');
    await flush();
    connection.cancelPairing();
    finishBody({ status: 'pending' });
    await pairing;
    await clock.advance(10000);
    expect(connection.getSnapshot().phase).toBe('unpaired');
    expect(connection.getSnapshot().invite).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("resumes a pairing check after backgrounding during the pairing POST", async () => {
    const { deps, calls } = makeStandardHarness();
    const fetch = deps.fetch;
    deps.fetch = async (path, init) => path === '/api/v1/pair'
      ? new Promise<RemoteResponse>(() => {}) : fetch(path, init);
    const connection = new RemotePhoneConnection(deps);
    connection.adoptInvitation(TOKEN);
    void connection.submitPairing(TOKEN, 'Phone');
    await flush();
    connection.onHidden();
    expect(connection.getSnapshot().phase).toBe('checking');
    connection.onVisible();
    await flush();
    expect(calls.filter(call => call.path === '/api/v1/pair/status')).toHaveLength(1);
    expect(connection.getSnapshot().phase).toBe('unpaired');
  });

  it("does not start network requests in a hidden page", async () => {
    const { deps, calls } = makeStandardHarness();
    let visible = false;
    deps.isVisible = () => visible;
    const connection = new RemotePhoneConnection(deps);
    connection.start();
    connection.onPageshow();
    await flush();
    expect(calls).toHaveLength(0);
    visible = true;
    connection.onVisible();
    await flush();
    expect(calls).toHaveLength(1);
  });

  it("marks an in-flight action unknown on hide and never replays it", async () => {
    const harness = makeStandardHarness();
    const fetch = harness.deps.fetch;
    let posts = 0;
    harness.deps.fetch = async (path, init) => {
      if (path === '/api/v1/commands') { posts += 1; return new Promise<RemoteResponse>(() => {}); }
      return fetch(path, init);
    };
    const connection = new RemotePhoneConnection(harness.deps);
    connection.start(); await flush();
    await connection.submitPairing(TOKEN, 'Phone');
    await harness.clock.advance(2000);
    harness.sockets[0].emit(snapshotBody(3, sampleDeck));
    connection.pressControl(sampleDeck.pages[0].sections[0].controls[0]);
    await flush();
    connection.onHidden();
    expect(connection.getSnapshot().result?.state).toBe('unknown');
    connection.onVisible(); await flush();
    harness.sockets[1].emit(snapshotBody(3, sampleDeck));
    await harness.clock.advance(20000);
    expect(posts).toBe(1);
  });

  it("bounds stalled command bodies and reports unknown without retry", async () => {
    const { connection, clock, calls } = await driveToActive(() => ({
      ok: true, status: 200, json: () => new Promise<unknown>(() => {}),
    }));
    connection.pressControl(sampleDeck.pages[0].sections[0].controls[0]);
    await flush();
    await clock.advance(12001);
    expect(connection.getSnapshot().result?.state).toBe('unknown');
    expect(connection.getSnapshot().busyControlId).toBeNull();
    expect(calls.filter(call => call.path === '/api/v1/commands')).toHaveLength(1);
  });

  it("bounds a socket that never sends its initial snapshot", async () => {
    const harness = makeStandardHarness();
    const connection = new RemotePhoneConnection(harness.deps);
    connection.start(); await flush();
    await connection.submitPairing(TOKEN, 'Phone');
    await harness.clock.advance(2000);
    expect(connection.getSnapshot().phase).toBe('connecting');
    await harness.clock.advance(12000);
    expect(connection.getSnapshot().phase).toBe('disconnected');
    expect(harness.sockets[0].closed).toBe(true);
    connection.pressControl(sampleDeck.pages[0].sections[0].controls[0]);
    await flush();
    expect(harness.calls.filter(call => call.path === '/api/v1/commands')).toHaveLength(0);
  });

  it("does not leave an unfinished server result looking like a completed request", async () => {
    const { connection } = await driveToActive((_path, init) => jsonResponse(200, {
      id: JSON.parse(String(init.body)).id, state: 'pending', message: 'Still running',
    }));
    connection.pressControl(sampleDeck.pages[0].sections[0].controls[0]);
    await flush();
    expect(connection.getSnapshot().result?.state).toBe('unknown');
    expect(connection.getSnapshot().result?.message).toContain('Check the desktop before retrying');
  });

  it("does not accept another command's confirmation", async () => {
    const { connection } = await driveToActive(() => jsonResponse(200, {
      id: 'unrelated', state: 'confirmed', message: 'Wrong result',
    }));
    connection.pressControl(sampleDeck.pages[0].sections[0].controls[0]);
    await flush();
    expect(connection.getSnapshot().result?.state).toBe('unknown');
  });

  it("rejects non-finite volume targets before sending anything", async () => {
    const { connection, calls } = await driveToActive();
    for (const value of [NaN, Infinity, -1, 101]) connection.commitVolume(sampleDeck.pages[1].sections[0].controls[0], value);
    await flush();
    expect(calls.filter(call => call.path === '/api/v1/commands')).toHaveLength(0);
  });

  it("stops reconnect loops on a terminal auth error", async () => {
    let statusCalls = 0;
    const { deps, clock, calls } = createHarness((path) => {
      if (path === "/api/v1/pair/status") {
        statusCalls += 1;
        if (statusCalls === 1) return jsonResponse(401, { error: "no cookie" });
        return jsonResponse(200, { requestId: "r1", status: "approved" });
      }
      if (path === "/api/v1/pair") return jsonResponse(200, { requestId: "r1", status: "pending" });
      if (path === "/api/v1/state") return jsonResponse(401, { error: "revoked" });
      return jsonResponse(404, { error: "nope" });
    });
    const connection = new RemotePhoneConnection(deps);
    connection.start();
    await flush();
    await connection.submitPairing(TOKEN, "My phone");
    await flush();
    await clock.advance(2000);
    expect(connection.getSnapshot().phase).toBe("revoked");
    const stateCalls = calls.filter((call) => call.path === "/api/v1/state").length;
    await clock.advance(60000);
    expect(calls.filter((call) => call.path === "/api/v1/state").length).toBe(stateCalls);
  });

  it("keeps a bounded newest-first activity log of completed outcomes", async () => {
    let sequence = 0;
    const { connection } = await driveToActive((_path, init) => jsonResponse(200, {
      id: JSON.parse(String(init.body)).id, state: "confirmed", message: `Outcome ${++sequence}`,
    }));
    const control = sampleDeck.pages[0].sections[0].controls[0];
    for (let index = 0; index < 15; index += 1) {
      connection.pressControl(control);
      await flush();
    }
    const activity = connection.getSnapshot().activity;
    expect(activity).toHaveLength(10);
    expect(activity[0]).toMatchObject({ label: control.label, state: "confirmed", message: "Outcome 15" });
    expect(activity[9].message).toBe("Outcome 6");
    expect(new Set(activity.map((entry) => entry.id)).size).toBe(10);
    expect(connection.getSnapshot().warning).toBeNull();
  });

  it("quietly completes sent media keys, accepting only unknown state and never replaying", async () => {
    expect(parseCommandResult({ state: "confirmed", code: "media_key_sent" })).toBeNull();
    expect(parseCommandResult({ state: "unknown", code: "media_key_sent" })).toMatchObject({ state: "unknown", code: "media_key_sent" });
    let count = 0;
    const { connection } = await driveToActive((_path, init) => {
      count += 1;
      return jsonResponse(200, { id: JSON.parse(String(init.body)).id, state: "unknown", code: "media_key_sent" });
    });
    const control = sampleDeck.pages.flatMap(page => page.sections.flatMap(section => section.controls)).find(control => control.action === "media-play-pause")!;
    connection.pressControl(control);
    await flush();
    expect(count).toBe(1);
    expect(connection.getSnapshot()).toMatchObject({ busyControlId: null, result: null, resultKind: "none", warning: null, activity: [] });
    connection.pressControl(control);
    await flush();
    expect(count).toBe(2);
  });

  it("still warns for plugin unknown outcomes", async () => {
    const { connection } = await driveToActive((_path, init) => jsonResponse(200, {
      id: JSON.parse(String(init.body)).id, state: "unknown", code: "plugin_outcome_unknown", message: "Inspect plugin state before retrying.",
    }));
    connection.pressControl(sampleDeck.pages[0].sections[0].controls[0]);
    await flush();
    expect(connection.getSnapshot().resultKind).toBe("unknown");
    expect(connection.getSnapshot().warning).toBeTruthy();
    expect(connection.getSnapshot().activity[0].state).toBe("unknown");
  });

  it("retains a visible unknown warning and clears the log on a new session", async () => {
    let fail = true;
    const { connection } = await driveToActive((_path, init) => {
      if (fail) throw new Error("network lost");
      return jsonResponse(200, { id: JSON.parse(String(init.body)).id, state: "confirmed" });
    });
    const control = sampleDeck.pages[0].sections[0].controls[0];
    connection.pressControl(control);
    await flush();
    expect(connection.getSnapshot().warning).toContain("Check the desktop before trying again");
    expect(connection.getSnapshot().activity[0]).toMatchObject({ label: control.label, state: "unknown" });
    fail = false;
    connection.pressControl(control);
    await flush();
    expect(connection.getSnapshot().activity.map((entry) => entry.state)).toEqual(["confirmed", "unknown"]);
    expect(connection.getSnapshot().warning).toContain(control.label);

    connection.start();
    expect(connection.getSnapshot().activity).toEqual([]);
    expect(connection.getSnapshot().warning).toBeNull();
  });

  it("does not revive a stopped instance from a stale response", async () => {
    const { deps, sockets } = makeStandardHarness();
    const connection = new RemotePhoneConnection(deps);
    connection.start();
    connection.stop();
    await flush();
    expect(sockets.length).toBe(0);
    expect(connection.getSnapshot().phase).toBe("checking");
  });
});

describe("phone sign out", () => {
  it("disconnects offline, clears loaded state, and suppresses every automatic resume", async () => {
    const storage = memoryStorage();
    const { connection, sockets, clock, calls } = await driveToActive(undefined, storage);
    expect(connection.getSnapshot().deck).toEqual(sampleDeck);
    connection.disconnect();
    expect(connection.getSnapshot()).toMatchObject({
      phase: "signedout", deck: null, revision: null, pageId: null,
      externalThemes: [], preparedThemes: [], activity: [], warning: null,
      statusText: "Disconnected on this phone.",
    });
    expect(loadPhoneSignedOut(storage)).toBe(true);
    expect(sockets[0].closed).toBe(true);
    const requestsAfterDisconnect = calls.length;

    connection.onVisible();
    connection.onPageshow();
    connection.onOnline();
    connection.start();
    sockets[0].emit(snapshotBody(9, sampleDeck));
    await clock.advance(60000);
    await flush();
    expect(calls).toHaveLength(requestsAfterDisconnect);
    expect(connection.getSnapshot().phase).toBe("signedout");
    expect(connection.getSnapshot().deck).toBeNull();

    const reloadHarness = makeStandardHarness();
    reloadHarness.deps.storage = storage;
    const reloaded = new RemotePhoneConnection(reloadHarness.deps);
    reloaded.start();
    reloaded.onVisible();
    reloaded.onPageshow();
    reloaded.onOnline();
    await flush();
    expect(reloaded.getSnapshot().phase).toBe("signedout");
    expect(reloadHarness.calls).toHaveLength(0);
    reloaded.stop();
    connection.stop();
  });

  it("preserves an in-flight unknown warning and ignores stale socket callbacks", async () => {
    const { connection, sockets, clock, calls } = await driveToActive(
      () => new Promise<RemoteResponse>(() => {}),
    );
    const control = sampleDeck.pages[0].sections[0].controls[0];
    connection.pressControl(control);
    await flush();
    expect(connection.getSnapshot().busyControlId).toBe(control.id);
    connection.disconnect();
    expect(connection.getSnapshot().phase).toBe("signedout");
    expect(connection.getSnapshot().deck).toBeNull();
    expect(connection.getSnapshot().warning).toContain("Check the desktop");
    sockets[0].emit(snapshotBody(9, sampleDeck));
    await clock.advance(60000);
    await flush();
    expect(connection.getSnapshot().phase).toBe("signedout");
    expect(connection.getSnapshot().deck).toBeNull();
    expect(calls.filter((call) => call.path === "/api/v1/commands")).toHaveLength(1);
    connection.stop();
  });

  it("clears the saved disconnect only after a successful pending pairing POST", async () => {
    const storage = memoryStorage();
    storage.setItem("deck.phone.signedOut.v1", "true");
    const harness = makeStandardHarness();
    harness.deps.storage = storage;
    const connection = new RemotePhoneConnection(harness.deps);
    connection.start();
    await flush();
    expect(connection.getSnapshot().phase).toBe("signedout");
    expect(harness.calls).toHaveLength(0);

    await connection.submitPairing(TOKEN, "My phone");
    await flush();
    expect(connection.getSnapshot().phase).toBe("pending");
    expect(loadPhoneSignedOut(storage)).toBe(false);
    connection.stop();
  });

  it("allows explicit pairing after a signed-out app starts hidden and becomes visible", async () => {
    const storage = memoryStorage();
    storage.setItem("deck.phone.signedOut.v1", "true");
    const harness = makeStandardHarness();
    harness.deps.storage = storage;
    let visible = false;
    harness.deps.isVisible = () => visible;
    const connection = new RemotePhoneConnection(harness.deps);
    connection.start();
    visible = true;
    connection.onPageshow();
    expect(harness.calls).toHaveLength(0);
    await connection.submitPairing("234567", "My phone");
    await flush();
    expect(connection.getSnapshot().phase).toBe("pending");
    expect(loadPhoneSignedOut(storage)).toBe(false);
    connection.stop();
  });

  it("keeps the saved disconnect after a refused or uncertain pairing request", async () => {
    for (const outcome of ["refused", "uncertain"] as const) {
      const storage = memoryStorage();
      storage.setItem("deck.phone.signedOut.v1", "true");
      const harness = createHarness((path) => {
        if (path === "/api/v1/pair") {
          if (outcome === "uncertain") throw new Error("network lost");
          return jsonResponse(400, { error: "expired" });
        }
        return jsonResponse(404, {});
      });
      harness.deps.storage = storage;
      const connection = new RemotePhoneConnection(harness.deps);
      connection.start();
      await flush();
      await connection.submitPairing(TOKEN, "My phone");
      await flush();
      expect(connection.getSnapshot().phase).toBe("unpaired");
      expect(loadPhoneSignedOut(storage)).toBe(true);
      connection.stop();
    }
  });

  it("disconnects immediately but admits when the signed-out choice could not be saved", async () => {
    const failing: StorageLike = {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("full"); },
    };
    const { connection } = await driveToActive(undefined, failing);
    connection.disconnect();
    expect(connection.getSnapshot().phase).toBe("signedout");
    expect(connection.getSnapshot().deck).toBeNull();
    expect(connection.getSnapshot().statusText).toContain("could not remember that choice");
    connection.stop();
  });
});
