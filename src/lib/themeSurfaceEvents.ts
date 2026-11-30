export type ThemeSurfaceKeyHandler = (event: KeyboardEvent) => void;
export type ThemeSurfaceTouchMoveHandler = (event: TouchEvent) => void;

const handlers = new Set<ThemeSurfaceKeyHandler>();
const touchMoveHandlers = new Set<ThemeSurfaceTouchMoveHandler>();

/** Parent-side shortcut handlers for keys pressed inside an isolated surface. */
export function registerThemeSurfaceKeyHandler(handler: ThemeSurfaceKeyHandler): () => void {
  handlers.add(handler);
  return () => { handlers.delete(handler); };
}

/** Parent-side gesture handler for a touch that started inside an isolated surface. */
export function registerThemeSurfaceTouchMoveHandler(handler: ThemeSurfaceTouchMoveHandler): () => void {
  touchMoveHandlers.add(handler);
  return () => { touchMoveHandlers.delete(handler); };
}

/**
 * Forward a frame touchmove before the browser claims it for native scrolling. The frame's
 * listener is non-passive, so the shared handler can `preventDefault` the original event in
 * the frame's realm; a non-cancelable move is left alone.
 */
export function forwardThemeSurfaceTouchMove(event: TouchEvent) {
  if (!event.cancelable) return;
  for (const handler of [...touchMoveHandlers]) handler(event);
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
