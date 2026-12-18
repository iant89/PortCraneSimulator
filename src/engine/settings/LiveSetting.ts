/**
 * A setting value that running systems can follow. The menu writes it; the
 * renderer, sound and input read it and subscribe to apply changes live,
 * without restarting the scene. No UI code lives here.
 */
export class LiveSetting<T> {
  private readonly listeners = new Set<(value: T) => void>();

  constructor(private current: T) {}

  get value(): T {
    return this.current;
  }

  set(value: T): void {
    this.current = value;
    this.listeners.forEach((l) => l(value));
  }

  /** Calls `listener` now and on every change; returns the unsubscribe function. */
  subscribe(listener: (value: T) => void): () => void {
    this.listeners.add(listener);
    listener(this.current);
    return () => this.listeners.delete(listener);
  }
}
