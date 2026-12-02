import { useEffect, useState } from "react";
import { ControlTile } from "../components/ControlTile";
import type { Control, Theme } from "../lib/types";
import { SimulatedDesktop } from "./SimulatedDesktop";
import {
  INITIAL_DECK_STATE,
  MINI_DECK_CONTROLS,
  SCENES,
  applyMiniControl,
  type DeckDemoState,
} from "./data";
import "./landing.css";

interface MiniDeckProps {
  onInteract?: () => void;
  autoplay?: boolean;
  showcase?: boolean;
  shortcuts?: boolean;
  appearance?: Theme;
}

const DEMO_SEQUENCE = [0, 1, 2, 3, 4, 1, 3] as const;

export function MiniDeck({ onInteract, autoplay = false, showcase = false, shortcuts = true,
  appearance = "dark" }: MiniDeckProps) {
  const [state, setState] = useState<DeckDemoState>(INITIAL_DECK_STATE);
  const [held, setHeld] = useState<Record<string, string>>({});
  const [running, setRunning] = useState(autoplay);
  const [visible, setVisible] = useState(false);
  const [reduced, setReduced] = useState(false);
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const [step, setStep] = useState(0);

  useEffect(() => {
    if (!autoplay || !node) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const updateMotion = () => { setReduced(motion.matches); if (motion.matches) setRunning(false); };
    updateMotion();
    motion.addEventListener("change", updateMotion);
    let inView = false;
    const updateVisibility = () => setVisible(inView && !document.hidden);
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      updateVisibility();
    }, { threshold: 0.25 });
    observer.observe(node);
    document.addEventListener("visibilitychange", updateVisibility);
    return () => {
      observer.disconnect();
      motion.removeEventListener("change", updateMotion);
      document.removeEventListener("visibilitychange", updateVisibility);
    };
  }, [autoplay, node]);

  useEffect(() => {
    if (!autoplay || !running || !visible || reduced) return;
    const timer = window.setTimeout(() => {
      const control = MINI_DECK_CONTROLS[DEMO_SEQUENCE[step % DEMO_SEQUENCE.length]];
      setState((prev) => applyMiniControl(prev, control, control.action === "volume" ? (prev.volume === 42 ? 72 : 42) : undefined));
      setHeld((prev) => ({ ...prev, simulation: control.id }));
      setStep((prev) => prev + 1);
    }, 2200);
    return () => window.clearTimeout(timer);
  }, [autoplay, running, visible, reduced, step]);

  useEffect(() => {
    if (!held.simulation) return;
    const timer = window.setTimeout(() => release("simulation"), 240);
    return () => window.clearTimeout(timer);
  }, [held.simulation, step]);

  function interrupt() {
    setRunning(false);
    release("simulation");
    onInteract?.();
  }

  function hold(source: string, id: string) {
    setHeld((prev) => ({ ...prev, [source]: id }));
  }

  function release(source: string) {
    setHeld((prev) => {
      const next = { ...prev };
      delete next[source];
      return next;
    });
  }

  useEffect(() => {
    if (!shortcuts) return;
    const pressable = MINI_DECK_CONTROLS.filter((c) => c.action !== "volume");
    function onKeyDown(event: KeyboardEvent) {
      if (autoplay && (!visible || document.hidden)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" ||
          (event.target as HTMLElement | null)?.closest?.('[contenteditable]:not([contenteditable="false"])')) return;
      const idx = Number(event.key) - 1;
      if (idx >= 0 && idx < pressable.length) {
        if (event.repeat) return;
        const control = pressable[idx];
        hold(`shortcut:${event.code || event.key}`, control.id);
        setState((prev) => applyMiniControl(prev, control));
        interrupt();
      }
    }
    function onKeyUp(event: KeyboardEvent) {
      release(`shortcut:${event.code || event.key}`);
    }
    function reset() { setHeld({}); }
    function onVisibilityChange() {
      if (document.hidden) reset();
    }
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", reset);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", reset);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [onInteract, shortcuts, autoplay, visible]);

  function fire(control: Control, volume?: number) {
    setState((prev) => applyMiniControl(prev, control, volume));
    interrupt();
  }

  return (
    <div ref={setNode} className={showcase ? "lp-functional-demo" : "lp-hero-demo"}>
      {autoplay && <div className="lp-demo-toolbar">
        <span>Simulated demo · {running && !reduced ? "Auto tour" : "Try the keys"}</span>
        <div>
          <button type="button" className="lp-demo-button" aria-label={running ? "Pause demo" : "Play demo"}
            aria-pressed={running} disabled={reduced} onClick={() => { setHeld({}); setRunning(!running); }}>
            {running ? "Pause" : "Play"}
          </button>
          <button type="button" className="lp-demo-button" onClick={() => {
            setState(INITIAL_DECK_STATE); setHeld({}); setStep(0); setRunning(!reduced);
          }}>Replay</button>
        </div>
      </div>}
      <div className={showcase ? "lp-demo-stage" : undefined}>
      <div className={showcase ? "lp-deck-wrap phone-section" : "lp-deck-wrap"} data-appearance={showcase ? appearance : undefined}>
      <div className={showcase ? `lp-showcase-grid${appearance === "glass" ? " phone-grid" : ""}` : "lp-deck-grid"} role="group" aria-label="Interactive mini deck"
        onPointerDownCapture={() => { if (autoplay) interrupt(); }}
        onKeyDownCapture={() => { if (autoplay) interrupt(); }}>
        {MINI_DECK_CONTROLS.map((control) => {
          const displayControl =
            control.action === "obs-scene"
              ? { ...control, label: SCENES[state.sceneIndex], scene: SCENES[state.sceneIndex] }
              : control.action === "mic-mute"
                ? { ...control, label: state.micMuted ? "Mic muted" : "Mic live" }
                : control;
          return (
            <div
              key={control.id}
              style={{ display: "contents" }}
              onPointerDown={(event) => {
                const button = (event.target as HTMLElement).closest("button");
                if (!button || event.button !== 0) return;
                button.setPointerCapture(event.pointerId);
                hold(`pointer:${event.pointerId}`, control.id);
              }}
              onPointerUp={(event) => release(`pointer:${event.pointerId}`)}
              onPointerCancel={(event) => release(`pointer:${event.pointerId}`)}
              onLostPointerCapture={(event) => release(`pointer:${event.pointerId}`)}
              onKeyDown={(event) => {
                if (!(event.target as HTMLElement).closest("button") ||
                    (event.key !== " " && event.key !== "Enter")) return;
                if (event.repeat) { event.preventDefault(); return; }
                hold(`button:${control.id}:${event.key}`, control.id);
              }}
              onKeyUp={(event) => release(`button:${control.id}:${event.key}`)}
              onBlur={() => {
                release(`button:${control.id}: `);
                release(`button:${control.id}:Enter`);
              }}
            >
              <ControlTile
                control={showcase ? { ...displayControl, id: `showcase-${control.id}`, ...(appearance === "glass" && control.action === "media-play-pause" ? { columnSpan: 4 } : {}) } : displayControl}
                variant="phone"
                appearance={appearance}
                volume={state.volume}
                pressed={Object.values(held).includes(control.id)}
                onPrimary={() => fire(control)}
                onVolumeChange={(val) => { interrupt(); setState((prev) => ({ ...prev, volume: val })); }}
                onVolumeCommit={(val) => fire(control, val)}
              />
            </div>
          );
        })}
      </div>

      <div className="lp-deck-readout">
        <span className="lp-status-pill" role="status" aria-live={running ? "off" : "polite"}>
          <span className={`lp-led${state.micMuted ? " is-muted" : ""}`} aria-hidden="true" />
          <span>{!shortcuts && state.status === INITIAL_DECK_STATE.status ? "Tap a key to try it" : state.status}</span>
        </span>
        <span className="lp-readout-meta">{state.volume}%</span>
      </div>
      </div>
      {showcase && <SimulatedDesktop state={state} />}
      </div>
    </div>
  );
}
