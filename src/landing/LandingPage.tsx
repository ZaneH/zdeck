import { useState } from "react";
import { ArrowDown, BookOpen, Download, Github, MessagesSquare, Smartphone } from "lucide-react";
import { BrandMark } from "../components/BrandMark";
import { ACCENTS, type Accent } from "../lib/types";
import { LINKS } from "./data";
import { DeckShowcase } from "./DeckShowcase";
import { InstallTabs } from "./InstallTabs";
import { MiniDeck } from "./MiniDeck";
import { SdkSnippet } from "./SdkSnippet";
import "./landing.css";

type PanelTab = "deck" | "sdk";
interface LandingPageProps {
  initialAccent?: Accent;
  initialTab?: PanelTab;
}

export function LandingPage({ initialAccent = ACCENTS[0].value, initialTab = "deck" }: LandingPageProps) {
  const [tab, setTab] = useState<PanelTab>(initialTab);
  return <div className="lp-page" style={{ ["--accent" as string]: initialAccent }}>
    <div className="lp-shell">
      <header className="lp-header">
        <a href="#top" className="lp-brand"><span className="lp-brand-tilt"><BrandMark /></span><span>zDeck</span></a>
        <nav className="lp-header-links" aria-label="Links">
          <a href={LINKS.github} target="_blank" rel="noreferrer" aria-label="GitHub"><Github size={19} aria-hidden="true" /></a>
          <a href={LINKS.docs} onClick={() => setTab("sdk")} aria-label="Plugin SDK"><BookOpen size={19} aria-hidden="true" /></a>
          <a href={LINKS.harmony} aria-label="Harmony community"><MessagesSquare size={19} aria-hidden="true" /></a>
          <a href="#download" className="lp-nav-download" aria-label="Download zDeck — coming soon"><Download size={16} aria-hidden="true" /><span className="lp-nav-download-label">Download</span><span className="lp-soon">Soon</span></a>
        </nav>
      </header>
      <main id="top">
        <div className="lp-main">
          <div className="lp-pitch" id="download">
            <h1 className="lp-title">Your next action.<br />One tap away.</h1>
            <p className="lp-copy">Turn your phone into a tactile macro deck. Control OBS scenes, system audio, Spotify, and your own plugins from any browser.</p>
            <div className="lp-download-block">
              <button type="button" className="lp-download" disabled aria-describedby="lp-release-note"><Download size={18} aria-hidden="true" />Download zDeck<span className="lp-soon">Soon</span></button>
              <p id="lp-release-note">Not released yet. Follow the build on <a href={LINKS.github} target="_blank" rel="noreferrer">GitHub</a>.</p>
            </div>
            <InstallTabs />
            <div className="lp-facts"><span>MIT open source</span><span>No account or cloud</span><span>Pairs over local QR</span></div>
          </div>
          <section className="lp-panel" aria-label="Interactive deck preview">
            <div className="lp-panel-bar"><span>Meet your new shortcuts</span><span className="lp-readout-meta">Try keys 1–4</span></div>
            <MiniDeck autoplay />
          </section>
        </div>
        <a className="lp-explore-link" href="#explore" onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          const target = document.getElementById("explore");
          window.history.pushState(null, "", "#explore");
          target?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "start" });
          target?.focus({ preventScroll: true });
        }}>Explore the deck <ArrowDown size={20} aria-hidden="true" /></a>
        <div id="docs" className="lp-lower-tabs" role="group" aria-label="Explore zDeck">
          <button type="button" aria-pressed={tab === "deck"} onClick={() => setTab("deck")}>In action</button>
          <button type="button" aria-pressed={tab === "sdk"} onClick={() => setTab("sdk")}>Build a plugin</button>
        </div>
        <div id={tab === "sdk" ? "explore" : undefined} tabIndex={-1}>
          {tab === "deck" ? <DeckShowcase initialAccent={initialAccent} /> : <section className="lp-sdk-section">
            <div><h2>Make your own shortcut.</h2><p>A small TypeScript plugin. A new button on your deck.</p></div><SdkSnippet />
          </section>}
        </div>
        <section className="lp-second-life" aria-labelledby="lp-second-life-title">
          <div className="lp-spare-phone" aria-hidden="true"><Smartphone size={64} strokeWidth={1.25} /></div>
          <div>
            <h2 id="lp-second-life-title">Remember that phone in the junk drawer?<br />Give it a second life.</h2>
            <p>A spare phone. An old tablet. The one already on your desk. Put your everyday shortcuts within reach.</p>
            <div className="lp-closing-actions">
              <button type="button" className="lp-download" disabled><Download size={18} aria-hidden="true" />Download zDeck<span className="lp-soon">Soon</span></button>
              <a href={LINKS.harmony}><MessagesSquare size={17} aria-hidden="true" />Come hang out while we build</a>
            </div>
          </div>
        </section>
      </main>
      <footer className="lp-footer">
        <div className="lp-footer-brand"><a href="#top" className="lp-brand"><BrandMark /><span>zDeck</span></a><p>Your phone. Your shortcuts.</p><span>Free and open source · MIT licensed</span></div>
        <nav className="lp-footer-links" aria-label="Product"><span>Explore</span><a href="#explore" onClick={() => setTab("deck")}>See it in action</a><a href={LINKS.download}>Download <span className="lp-soon">Soon</span></a><a href={LINKS.docs} onClick={() => setTab("sdk")}>Plugin SDK</a></nav>
        <nav className="lp-footer-links" aria-label="Community"><span>Say hello</span><a href={LINKS.github} target="_blank" rel="noreferrer">GitHub</a><a href={LINKS.discord}>Discord</a><a href={LINKS.harmony}>Harmony</a></nav>
      </footer>
    </div>
  </div>;
}
