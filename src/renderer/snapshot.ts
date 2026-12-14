import { useSyncExternalStore } from 'react';
import type { Snapshot } from './bing-bong';

// Main's latest snapshot, as an external store: main pushes one on every change, and every
// call that changes something (toggle, a settings update) answers with one.
let current: Snapshot | null = null;
const listeners = new Set<() => void>();

export function setSnapshot(next: Snapshot): void {
  current = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Subscribed once for the window's lifetime: the bridge has no way to unsubscribe
window.bingBong.onUpdate(setSnapshot);
void window.bingBong.get().then(setSnapshot);

/** The latest snapshot, or null until main has sent the first one. */
export function useSnapshot(): Snapshot | null {
  return useSyncExternalStore(subscribe, () => current);
}
