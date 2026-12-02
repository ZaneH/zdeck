import { Mic, MicOff, Music2, Monitor, Video } from "lucide-react";
import { SCENES, TRACKS, type DeckDemoState } from "./data";

export function SimulatedDesktop({ state }: { state: DeckDemoState }) {
  return <div className="lp-desktop" role="group" aria-label="Simulated computer">
    <div className="lp-desktop-bar"><Monitor size={14} aria-hidden="true" /><span>Your computer</span><span>Simulation</span></div>
    <section className="lp-scene-app" aria-label="Scene preview">
      <div className="lp-app-heading"><span>OBS scene</span><strong>{SCENES[state.sceneIndex]}</strong></div>
      <div className={`lp-scene-view lp-scene-${state.sceneIndex}`}>
        {state.sceneIndex === 0 ? <><div className="lp-camera-person"><Video size={32} aria-hidden="true" /></div><span>Camera</span></>
          : state.sceneIndex === 1 ? <><div className="lp-desktop-windows"><div /><div /><div /></div><span>Desktop</span></>
          : <><span className="lp-brb">Be right back</span><span>Taking a short break</span></>}
      </div>
      <div className={`lp-microphone${state.micMuted ? " is-muted" : ""}`}>
        {state.micMuted ? <MicOff size={16} aria-hidden="true" /> : <Mic size={16} aria-hidden="true" />}
        <span>{state.micMuted ? "Microphone muted" : "Microphone live"}</span>
        <div className="lp-audio-bars" aria-hidden="true">{[30, 55, 75, 45, 90, 60, 35].map((height, i) =>
          <i key={i} style={{ height: state.micMuted ? 3 : height / 4 }} />)}</div>
      </div>
    </section>
    <section className="lp-music-app" aria-label="Music player">
      <div className={`lp-album${state.playing ? " is-playing" : ""}`}><Music2 size={22} aria-hidden="true" /></div>
      <div><strong>{TRACKS[state.trackIndex]}</strong><span>{state.playing ? "Playing" : "Paused"} · Demo playlist</span></div>
    </section>
    <div className="lp-output"><span>Speakers</span><meter min="0" max="100" value={state.volume} aria-label="Simulated speaker volume" /><span>{state.volume}%</span></div>
  </div>;
}
