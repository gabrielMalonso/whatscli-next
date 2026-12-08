import { watch } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import { Observability, OBS_LIMITS } from './observability.js';

export function observeProcess(observer: Observability) {
  let sampler: ReturnType<typeof setInterval> | undefined;
  let watcher: FSWatcher | undefined;
  let watchDegraded = false;
  let lastCpu = process.cpuUsage();
  let stopped = false;

  const sample = (): void => {
    if (!observer.enabled) return;
    const mem = process.memoryUsage();
    const cpu = process.cpuUsage(lastCpu);
    lastCpu = process.cpuUsage();
    observer.record('process', {
      rssBytes: mem.rss,
      heapUsedBytes: mem.heapUsed,
      heapTotalBytes: mem.heapTotal,
      externalBytes: mem.external,
      uptimeSeconds: Math.floor(process.uptime()),
      cpuUserMs: Math.round(cpu.user / 1000),
      cpuSystemMs: Math.round(cpu.system / 1000),
    });
    observer.maintain();
  };

  const reconcile = (force = false): void => {
    if (stopped) return;
    if (!force && !watchDegraded) return;
    observer.refresh();
    if (observer.enabled && !sampler) {
      sampler = setInterval(sample, OBS_LIMITS.sampleMs);
      sampler.unref();
    } else if (!observer.enabled && sampler) {
      clearInterval(sampler);
      sampler = undefined;
    }
  };

  try {
    watcher = watch(observer.directory, (_event, name) => {
      if (name === 'observability.json' || name === null) reconcile(true);
    });
    watcher.on('error', () => {
      watchDegraded = true;
    });
    watcher.unref();
  } catch {
    watchDegraded = true;
  }

  reconcile(true);

  return {
    reconcile,
    status() {
      reconcile(true);
      return {
        ...observer.status(),
        samplerActive: sampler !== undefined,
        preferenceWatchDegraded: watchDegraded,
      };
    },
    stop() {
      stopped = true;
      if (sampler) {
        clearInterval(sampler);
        sampler = undefined;
      }
      watcher?.close();
      watcher = undefined;
    },
  };
}
