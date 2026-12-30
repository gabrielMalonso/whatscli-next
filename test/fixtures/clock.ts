import type { RecoveryClock } from '../../src/health.js';

/** The time of a test, whose timers run only when the test runs them. */
export class ManualClock implements RecoveryClock {
  time = 1700000000000;
  tasks: { callback: () => void; delay: number; cancelled: boolean }[] = [];
  now = () => this.time;
  schedule(callback: () => void, delay: number) {
    const task = { callback, delay, cancelled: false };
    this.tasks.push(task);
    return () => {
      task.cancelled = true;
    };
  }
}
