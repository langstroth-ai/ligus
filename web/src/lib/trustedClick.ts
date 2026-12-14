/// Whether a click came from the person (the browser's own input), not from a
/// script or injected markup dispatching a synthetic event. Local-mode Confirm
/// (security off) answers only real clicks.
export function isTrustedClick(e: { nativeEvent: Event }): boolean {
  return e.nativeEvent.isTrusted === true;
}
