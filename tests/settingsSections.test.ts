import { afterEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SettingsSections } from "../src/components/SettingsSections";

afterEach(() => vi.unstubAllGlobals());
it.each([
  ["#/settings", "General"],
  ["#/settings/general", "General"],
  ["#/settings/themes", "Themes"],
  ["#/settings/phone", "Phone connection"],
  ["#/settings/integrations", "Integrations"],
  ["#/settings/plugins", "Plugins"],
  ["#/settings/footer", "Toolbar"],
  ["#/settings/unknown", "General"],
])("selects the accessible section for %s and preloads only the phone card alongside it", (hash, label) => {
  vi.stubGlobal("window", { location: { hash } });
  const html = renderToStaticMarkup(createElement(SettingsSections, {
    general: "General card", themes: "Theme card", phone: "Phone card", integrations: "Integration card", plugins: "Plugin card", footer: "Footer card",
  }));
  expect(html).toContain(`aria-current="page">${label}</a>`);
  expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  expect(html).toContain(`class="settings-group" role="region" aria-label="${label}"`);
  for (const section of ["general", "themes", "phone", "integrations", "plugins", "footer"]) {
    expect(html).toContain(`href="#/settings/${section}"`);
  }
  const cards = { General: "General card", Themes: "Theme card", "Phone connection": "Phone card", Integrations: "Integration card", Plugins: "Plugin card", Toolbar: "Footer card" };
  for (const [name, card] of Object.entries(cards)) {
    if (name === label || name === "Phone connection") expect(html).toContain(card);
    else expect(html).not.toContain(card);
  }
});

it("preloads phone inactive while other unopened tabs cannot read their settings", () => {
  vi.stubGlobal("window", { location: { hash: "#/settings/general" } });
  let integrationMounts = 0;
  function IntegrationProbe() { integrationMounts += 1; return createElement("p", null, "Integration card"); }
  const html = renderToStaticMarkup(createElement(SettingsSections, {
    general: "General card", phone: (active) => { expect(active).toBe(false); return "Phone card"; },
    themes: createElement(IntegrationProbe), plugins: createElement(IntegrationProbe), footer: createElement(IntegrationProbe),
    integrations: createElement(IntegrationProbe),
  }));
  expect(html).toContain("General card");
  expect(html).toContain('class="settings-group" hidden="" role="region" aria-label="Phone connection"');
  expect(html).toContain("Phone card");
  expect(html).not.toContain("Integration card");
  expect(integrationMounts).toBe(0);
});
