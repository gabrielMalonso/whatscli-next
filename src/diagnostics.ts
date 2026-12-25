/** A diagnostic value that is safe to log: fixed labels, codes, counters and booleans. */
export type LogValue = string | number | boolean | null;

/**
 * Write one JSON diagnostic line to stderr with an ISO-8601 `at` timestamp first.
 * Callers pass only fixed labels and safe scalars, never SDK objects or message content.
 */
export function writeDiagnostic(
  record: Record<string, LogValue | undefined>,
  now: () => Date = () => new Date(),
  write: (line: string) => unknown = (line) => process.stderr.write(line),
): void {
  write(JSON.stringify({ at: now().toISOString(), ...record }) + '\n');
}

/**
 * Project dependency console calls to one fixed label. Their arguments can contain sessions,
 * identifiers or interpolated exceptions; never forward them.
 */
export function installConsoleDiagnostics(observe?: () => void): () => void {
  const previous = {
    log: console.log,
    info: console.info,
    debug: console.debug,
    warn: console.warn,
    error: console.error,
  };
  const diagnostic = (): void => {
    observe?.();
    writeDiagnostic({ level: 'diagnostic', message: 'Dependency diagnostic' });
  };
  console.log =
    console.info =
    console.debug =
    console.warn =
    console.error =
      diagnostic;
  return () => {
    if (console.log === diagnostic) console.log = previous.log;
    if (console.info === diagnostic) console.info = previous.info;
    if (console.debug === diagnostic) console.debug = previous.debug;
    if (console.warn === diagnostic) console.warn = previous.warn;
    if (console.error === diagnostic) console.error = previous.error;
  };
}

const sdkMessages = new Set([
  'failed to process sender key distribution message',
  'stream errored out',
  'error in validating connection',
  'error in socket end handler',
  'error in sending keep alive',
  'keep alive called when WS not open',
  'Failed to upload pre-keys to server',
  'Failed to check/upload pre-keys during initialization',
  'failed to run digest after login',
  'failed to send initial passive iq',
  'error in handling message',
  'error in handling call',
  'failed to ack message after error',
  'Buffer timeout reached, auto-flushing',
  'transaction failed, rolling back',
]);

/** An exact static SDK label or a fixed issue category; msg itself is not public data. */
export function sdkDiagnostic(
  message: string,
  issue: string | undefined,
): string {
  return issue ?? (sdkMessages.has(message) ? message : 'SDK diagnostic');
}
