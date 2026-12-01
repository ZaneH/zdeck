import { useEffect, useState } from "react";
import { Clapperboard, MicOff, Play, Volume2, Plug, Pause, SkipBack, SkipForward,
  Music, Headphones, Camera, Monitor, Power, Lightbulb, Heart, Star, ListOrdered } from "lucide-react";
import type { ActionKind } from "../lib/types";
import type { BuiltinIconName, ControlIcon } from "../lib/icons";
import { isIconSource } from "../lib/icons";
import { useInsideIsolatedThemeSurface } from "../lib/themeSurfaceContext";

const icons = {
  "obs-scene": Clapperboard, "mic-mute": MicOff, "media-play-pause": Play, volume: Volume2,
  plugin: Plug, pause: Pause, "skip-back": SkipBack, "skip-forward": SkipForward,
  music: Music, headphones: Headphones, camera: Camera, monitor: Monitor, power: Power,
  lightbulb: Lightbulb, heart: Heart, star: Star,
} satisfies Record<BuiltinIconName, typeof Play>;

export function ActionIcon({ kind, icon, size = 20 }: { kind: ActionKind; icon?: ControlIcon; size?: number }) {
  const isolated = useInsideIsolatedThemeSurface();
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const [blob, setBlob] = useState<{ source: string; url: string } | null>(null);
  const source = icon?.type === "image" ? icon.src : null;

  // The frame's CSP allows only blob: images, so a host-owned data URL becomes a Blob URL.
  // This keeps the existing bounded image-icon contract; it is not a general asset loader.
  useEffect(() => {
    if (!isolated || !source || failedSource === source) return;
    let url: string | null = null;
    try {
      if (!isIconSource(source)) throw new Error("unsupported icon source");
      const [header, base64] = source.slice("data:".length).split(",", 2);
      const mime = header.slice(0, header.indexOf(";"));
      const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
      url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    } catch {
      setBlob(null);
      setFailedSource(source);
      return;
    }
    setBlob({ source, url });
    return () => {
      URL.revokeObjectURL(url!);
      setBlob(current => (current?.url === url ? null : current));
    };
  }, [isolated, source, failedSource]);

  const imageSource = source && failedSource !== source
    ? isolated ? (blob?.source === source ? blob.url : null) : source
    : null;
  if (imageSource) return <img src={imageSource} width={size} height={size} alt="" aria-hidden="true"
    className="control-icon-image" onError={() => setFailedSource(source)} />;
  // Inside the frame the data URL is forbidden, so hold the icon's space until the Blob URL exists.
  if (isolated && source && failedSource !== source) {
    return <span aria-hidden="true" style={{ width: size, height: size, display: "inline-block" }} />;
  }
  const Icon = icon?.type === "builtin" ? icons[icon.name] : kind === "workflow" ? ListOrdered : icons[kind];
  return <Icon size={size} aria-hidden="true" />;
}
