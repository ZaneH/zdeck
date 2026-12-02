import { useState } from "react";
import { ACCENTS, THEMES, type Accent, type Theme } from "../lib/types";
import { MiniDeck } from "./MiniDeck";
import "./landing.css";

interface DeckShowcaseProps {
  initialTheme?: Theme;
  initialAccent?: Accent;
}

export function DeckShowcase({ initialTheme = "dark", initialAccent = ACCENTS[0].value }: DeckShowcaseProps) {
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [accent, setAccent] = useState<Accent>(initialAccent);
  return <section id="explore" tabIndex={-1} className="lp-showcase" aria-labelledby="lp-showcase-title">
    <div className="lp-showcase-heading">
      <h2 id="lp-showcase-title">See what a tap can do.</h2>
      <p>Switch the scene. Mute your mic. Find your next track.<br />Try the keys and watch your workspace respond.</p>
    </div>
    <div className="lp-showcase-body">
      <aside className="lp-demo-settings" aria-label="Demo settings">
        <p>Your deck, your workflow.</p>
        <section className="lp-appearance-settings" aria-label="Appearance">
          <h3>Appearance</h3>
          <div className="lp-setting-group" role="group" aria-label="Deck appearance">
            <span>Built-in themes</span>
            <div className="lp-theme-choices">{THEMES.map(value => <button type="button" key={value}
              aria-pressed={theme === value} onClick={() => setTheme(value)}>{value === "macintosh" ? "Macintosh" : value.charAt(0).toUpperCase() + value.slice(1)}</button>)}</div>
          </div>
          <div className="lp-setting-group" role="group" aria-label="Deck accent">
            <span>Accent</span>
            <div className="lp-swatches">{ACCENTS.map(swatch => <button key={swatch.value} type="button"
              className={`lp-swatch${accent === swatch.value ? " is-active" : ""}`}
              style={{ ["--swatch" as string]: swatch.value }} aria-label={`${swatch.name} accent`}
              aria-pressed={accent === swatch.value} onClick={() => setAccent(swatch.value)} />)}</div>
          </div>
        </section>
      </aside>
      <div className="lp-showcase-preview" data-appearance={theme} style={{ ["--accent" as string]: accent }}>
        <MiniDeck autoplay showcase shortcuts={false} appearance={theme} />
      </div>
    </div>
  </section>;
}
