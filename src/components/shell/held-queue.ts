/**
 * The held half of Undo (D-100, D-522) as plain state, without React: an act waits UNDO_MS before it is written, one act
 * waits at a time, and Undo cancels the one still waiting. `UndoProvider` drives it and owns the toasts and the refresh;
 * held-queue.property.test.ts drives it with generated presses, timer ends and writes.
 */

export interface Result {
  ok: boolean;
  message: string;
}

export interface HeldAct {
  key: string;
  commit: () => Promise<Result>;
}

export interface Timers {
  set: (run: () => void, ms: number) => unknown;
  clear: (timer: unknown) => void;
}

export interface HeldEvents<H extends HeldAct> {
  /** A write starts: the act left the queue and its Undo no longer applies. */
  writing: (held: H) => void;
  /** The write ended, or threw (as a result that is not ok). */
  written: (held: H, result: Result) => void;
  /** The held keys changed. */
  changed: () => void;
}

const WRITE_FAILED: Result = { ok: false, message: "That did not save. Check your connection and try again." };

export class HeldQueue<H extends HeldAct> {
  private waiting = new Map<string, { held: H; timer: unknown }>();
  private keys: string[] = [];

  constructor(
    private readonly ms: number,
    private readonly timers: Timers,
    private readonly on: HeldEvents<H>,
  ) {}

  heldKeys = (): string[] => this.keys;

  get size(): number {
    return this.waiting.size;
  }

  has(key: string): boolean {
    return this.waiting.has(key);
  }

  /** Holds `held`. Any other act still waiting is written first, so Undo always means the last act. */
  hold(held: H): void {
    for (const k of [...this.waiting.keys()]) if (k !== held.key) void this.write(k);
    const before = this.waiting.get(held.key);
    if (before) this.timers.clear(before.timer);
    this.waiting.set(held.key, { held, timer: this.timers.set(() => void this.write(held.key), this.ms) });
    this.changedKeys();
  }

  /** Cancels `key` if it still waits. False once its write has started: a written act is never taken back here. */
  undo(key: string): H | null {
    const w = this.take(key);
    return w ? w.held : null;
  }

  /** Writes `key` now, if it still waits. */
  async write(key: string): Promise<void> {
    const w = this.take(key);
    if (!w) return;
    this.on.writing(w.held);
    let result: Result;
    try {
      result = await w.held.commit();
    } catch {
      result = WRITE_FAILED;
    }
    this.on.written(w.held, result);
  }

  /** Writes every act still waiting, in the order held. */
  async flush(): Promise<void> {
    await Promise.all([...this.waiting.keys()].map((k) => this.write(k)));
  }

  private take(key: string) {
    const w = this.waiting.get(key);
    if (!w) return null;
    this.timers.clear(w.timer);
    this.waiting.delete(key);
    this.changedKeys();
    return w;
  }

  private changedKeys() {
    this.keys = [...this.waiting.keys()];
    this.on.changed();
  }
}
