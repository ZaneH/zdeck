import { useState, type MouseEvent } from "react";
import { ArrowDown, Camera, Lightbulb, Mic, Music2, Rocket, Volume2 } from "lucide-react";
import { BrandMark } from "../components/BrandMark";
import { ACCENTS, type Accent } from "../lib/types";
import { LINKS } from "./data";
import { DeckShowcase } from "./DeckShowcase";
import { SdkSnippet } from "./SdkSnippet";
import "./landing.css";

type PanelTab = "deck" | "sdk";
interface LandingPageProps {
  initialAccent?: Accent;
  initialTab?: PanelTab;
}

export function LandingPage({ initialAccent = ACCENTS[0].value, initialTab = "deck" }: LandingPageProps) {
  const [tab, setTab] = useState<PanelTab>(initialTab);

  function explore(event: MouseEvent<HTMLAnchorElement>, nextTab?: PanelTab) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (nextTab) setTab(nextTab);
    const target = document.getElementById("explore");
    window.history.pushState(null, "", event.currentTarget.hash);
    target?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "start" });
    target?.focus({ preventScroll: true });
  }

  return <div className="lp-page" style={{ ["--accent" as string]: initialAccent }}>
    <div className="lp-shell">
      <header className="lp-header">
        <a href="#top" className="lp-brand"><BrandMark /><span>zDeck</span></a>
        <nav className="lp-header-links" aria-label="Links">
          <a href={LINKS.registry}>Registry</a>
          <a href={LINKS.github} target="_blank" rel="noreferrer">GitHub</a>
        </nav>
      </header>
      <main id="top">
        <section className="lp-hero" aria-labelledby="lp-title">
          <div className="lp-main">
            <div className="lp-pitch">
              <h1 id="lp-title" className="lp-title">Your phone.<br />Your control deck.</h1>
              <p className="lp-copy">Control your computer from any phone or tablet.</p>
              <div className="lp-primary-action">
                <a className="lp-cta" href={LINKS.github} target="_blank" rel="noreferrer">View on GitHub</a>
                <span>In development</span>
              </div>
              <p className="lp-facts">Open source. No account.</p>
            </div>
            <div className="lp-hero-visual" role="img" aria-label="Example zDeck layout on a phone, with controls for camera, microphone, music, volume, lights, and apps">
              <div className="lp-device">
                <div className="lp-device-screen">
                  <div className="lp-device-bar"><BrandMark /><span>My desk</span><span className="lp-led" /></div>
                  <div className="lp-device-grid">
                    {([[Camera, "Camera"], [Mic, "Mic"], [Music2, "Music"], [Volume2, "Volume"], [Lightbulb, "Lights"], [Rocket, "Launch"]] as const).map(([Icon, label]) =>
                      <div className="control-tile lp-device-key" key={label}><Icon size={26} aria-hidden="true" /><span className="tile-label">{label}</span></div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
          <a className="lp-explore-link" href="#explore" onClick={(event) => explore(event)}>Try it <ArrowDown size={18} aria-hidden="true" /></a>
        </section>
        <section id="explore" className="lp-explore" tabIndex={-1} aria-label="Explore zDeck">
          <div id="docs" className="lp-lower-tabs" role="group" aria-label="Explore zDeck">
            <button type="button" aria-pressed={tab === "deck"} onClick={() => setTab("deck")}>Try it</button>
            <button type="button" aria-pressed={tab === "sdk"} onClick={() => setTab("sdk")}>Build a plugin</button>
          </div>
          {tab === "deck" ? <DeckShowcase initialAccent={initialAccent} /> : <section className="lp-sdk-section">
            <div><h2>Make your own shortcut.</h2><p>A TypeScript plugin. A new button on your deck.</p></div><SdkSnippet />
          </section>}
        </section>
      </main>
      <footer className="lp-footer">
        <a href="#top" className="lp-brand"><BrandMark /><span>zDeck</span></a>
        <nav className="lp-footer-links" aria-label="Product">
          <a href={LINKS.registry}>Registry</a>
          <a href={LINKS.docs} onClick={(event) => explore(event, "sdk")}>Plugin SDK</a>
        </nav>
        <nav className="lp-footer-links" aria-label="Community">
          <a href={LINKS.github} target="_blank" rel="noreferrer">GitHub</a>
          <a href={LINKS.discord}>Discord</a>
          <a href={LINKS.harmony}>Harmony</a>
        </nav>
      </footer>
    </div>
  </div>;
}
