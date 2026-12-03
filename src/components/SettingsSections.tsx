import { useEffect, useState } from "react";
import type { ReactNode } from "react";

const sections = [["general", "General"], ["themes", "Themes"], ["phone", "Phone connection"], ["integrations", "Integrations"], ["plugins", "Plugins"], ["footer", "Toolbar"]] as const;
type SettingsSection = typeof sections[number][0];

function currentSection(): SettingsSection {
  const section = window.location.hash.split("/")[2];
  return section === "themes" || section === "phone" || section === "integrations" || section === "plugins" || section === "footer" ? section : "general";
}

export function SettingsSections({ general, themes, phone, integrations, plugins, footer }: Record<Exclude<SettingsSection, "phone">, ReactNode> & { phone: ReactNode | ((active: boolean) => ReactNode) }) {
  // Preload phone status on entry; other sections mount on first visit.
  // Keep mounted sections so unsaved fields survive tab switches.
  const [view, setView] = useState(() => {
    const active = currentSection();
    return { active, visited: active === "phone" ? [active] : [active, "phone"] as SettingsSection[] };
  });
  useEffect(() => {
    const onHash = () => setView(({ active, visited }) => {
      const section = currentSection();
      if (section === active) return { active, visited };
      return { active: section, visited: visited.includes(section) ? visited : [...visited, section] };
    });
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const content = { general, themes, phone: typeof phone === "function" ? phone(view.active === "phone") : phone, integrations, plugins, footer };
  return <>
    <nav className="settings-nav" aria-label="Settings sections">
      {sections.map(([section, label]) => <a key={section} href={`#/settings/${section}`} aria-current={view.active === section ? "page" : undefined}>{label}</a>)}
    </nav>
    {sections.filter(([section]) => view.visited.includes(section)).map(([section, label]) => <div key={section} className="settings-group"
      hidden={view.active !== section} role="region" aria-label={label}>{content[section]}</div>)}
  </>;
}
