import { DEFAULT_CONNECTION_CONFIG, fetchLatestWaWebVersion } from 'baileys';
import type { WAVersion } from 'baileys';
import { CommandError } from './errors.js';

/**
 * The WhatsApp Web version a socket announces. WhatsApp refuses versions below its current
 * minimum with 405 before authentication, so the bundled SDK constant goes stale on its own.
 * `live` was read from WhatsApp Web; `bundled` is the SDK constant used when that read fails;
 * `pinned` was set by the operator through WHATSCLI_WA_VERSION.
 */
export type VersionResolution = {
  version: WAVersion;
  source: 'live' | 'bundled' | 'pinned';
};

export type VersionResolver = () => Promise<VersionResolution>;

export const VERSION_LOOKUP_TIMEOUT_MS = 10_000;

/** Operator override: announce exactly this version (`2.3000.N`) instead of looking it up. */
export const PINNED_VERSION_ENV = 'WHATSCLI_WA_VERSION';

/**
 * The daemon's version source: a pinned version when the operator set one, otherwise the
 * live lookup. An unparseable pin is a configuration error, never silently ignored.
 */
export function versionResolver(
  env: Record<string, string | undefined> = process.env,
): VersionResolver {
  const pinned = env[PINNED_VERSION_ENV];
  if (pinned === undefined || pinned === '') return liveWaVersion;
  const version = parseVersion(pinned);
  if (!version)
    throw new CommandError(
      'INVALID_ARGUMENT',
      `${PINNED_VERSION_ENV} must look like 2.3000.1234567890`,
    );
  return async () => ({ version, source: 'pinned' });
}

export function parseVersion(text: string): WAVersion | undefined {
  if (!/^\d+\.\d+\.\d+$/.test(text)) return undefined;
  const parts = text.split('.').map(Number);
  return validVersion(parts) ? parts : undefined;
}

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
