import { DEFAULT_CONNECTION_CONFIG, fetchLatestWaWebVersion } from 'baileys';
import type { WAVersion } from 'baileys';

/**
 * The WhatsApp Web version a socket announces. WhatsApp refuses versions below its current
 * minimum with 405 before authentication, so the bundled SDK constant goes stale on its own.
 * `live` was read from WhatsApp Web; `bundled` is the SDK constant used when that read fails.
 */
export type VersionResolution = {
  version: WAVersion;
  source: 'live' | 'bundled';
};

export type VersionResolver = () => Promise<VersionResolution>;

export const VERSION_LOOKUP_TIMEOUT_MS = 10_000;

/** Ask WhatsApp Web for its current client revision; fall back to the SDK constant. */
export async function liveWaVersion(): Promise<VersionResolution> {
  try {
    const result = await fetchLatestWaWebVersion({
      signal: AbortSignal.timeout(VERSION_LOOKUP_TIMEOUT_MS),
    });
    if (result.isLatest && validVersion(result.version)) {
      const [primary, secondary, revision] = result.version;
      return { version: [primary, secondary, revision], source: 'live' };
    }
  } catch {
    /* The SDK already falls back on fetch errors; anything else also uses the constant. */
  }
  const [primary, secondary, revision] = DEFAULT_CONNECTION_CONFIG.version;
  return { version: [primary, secondary, revision], source: 'bundled' };
}

export function validVersion(version: unknown): version is WAVersion {
  return (
    Array.isArray(version) &&
    version.length === 3 &&
    version.every((part) => Number.isSafeInteger(part) && part > 0)
  );
}

export function sameVersion(
  a: WAVersion | undefined,
  b: WAVersion | undefined,
): boolean {
  return (
    a !== undefined && b !== undefined && a.every((part, i) => part === b[i])
  );
}

export const formatVersion = (version: WAVersion): string => version.join('.');
