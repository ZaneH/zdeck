import { Dropdown } from "./Dropdown";
import type { ThemePreferences, ThemeSettingsGroup } from "../lib/themeSettings";

/** All controls come from validated package declarations, built-in or installed. */
export function ThemeSettingsCard({ groups, preferences, onChange, disabled = false, error, onRetry }: {
  groups: ThemeSettingsGroup[];
  preferences: ThemePreferences;
  onChange(identity: string, setting: string, option: string): void;
  disabled?: boolean;
  error?: string | null;
  onRetry?(): void;
}) {
  if (!groups.length && !error) return null;
  return <section className="settings-card">
    <h2>Theme settings</h2>
    {groups.map(group => <div key={group.identity} className="theme-settings-group">
      <h3>{group.package.name}</h3>
      <div className="appearance-fields">
        {group.package.settings?.map(setting => {
          const stored = preferences.values[group.identity]?.[setting.id];
          return <Dropdown key={setting.id} label={setting.label} disabled={disabled}
            value={setting.options.some(option => option.id === stored) ? stored! : setting.default}
            options={setting.options.map(option => ({ value: option.id, label: option.label }))}
            onChange={option => onChange(group.identity, setting.id, option)} />;
        })}
      </div>
    </div>)}
    {error ? <p className="settings-error" role="alert">{error} {onRetry ? <button type="button" className="button secondary small" onClick={onRetry}>Retry theme settings</button> : null}</p> : null}
  </section>;
}
