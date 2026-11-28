export type ThemeSurfaceKeyHandler = (event: KeyboardEvent) => void;

const handlers = new Set<ThemeSurfaceKeyHandler>();

/** Parent-side shortcut handlers for keys pressed inside an isolated surface. */
export function registerThemeSurfaceKeyHandler(handler: ThemeSurfaceKeyHandler): () => void {
  handlers.add(handler);
  return () => { handlers.delete(handler); };
}

/**
 * Forward a key from the frame's own document to the host, in the bubble phase after React
 * controls. The original native event is passed through, so the browser (not a clone) gets
 * `preventDefault` and `event.target` stays the focused element in the frame's realm.
 */
export function forwardThemeSurfaceKey(event: KeyboardEvent) {
  if (event.defaultPrevented) return;
  const target = event.target as Node | null;
  const doc = target?.nodeType === 9 ? (target as Document) : target?.ownerDocument;
  if (doc?.querySelector("dialog[open], [role='menu']")) return;
  for (const handler of [...handlers]) handler(event);
}
