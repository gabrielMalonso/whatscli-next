import { Writable } from 'node:stream';
import { pino } from 'pino';
import { sdkDiagnostic, writeDiagnostic } from './diagnostics.js';
import { frameCensus } from './frame-census.js';
import type { FrameSink } from './frame-census.js';
import {
  diagnosticIssue,
  diagnosticScope,
  MESSAGE_SCOPED_ISSUES,
} from './health.js';
import type { DiagnosticScope } from './health.js';
import type { Observability } from './observability.js';
import { object } from './protocol.js';
import { decode } from './store.js';

type Source = {
  issue: (name: string, bestEffort: boolean, scope?: DiagnosticScope) => void;
  observability: Pick<Observability, 'record'>;
  stopped: () => boolean;
  /** Where the census of stanza envelopes goes, when it is on. */
  frames: FrameSink | undefined;
};

/** The logger given to the SDK: only fixed labels leave it, and known problems become issues. */
export function sdkLogger({ issue, observability, stopped, frames }: Source) {
  const diagnostics = new Writable({
    write(chunk: Buffer, _encoding, next) {
      try {
        const record = object(decode<unknown>(chunk.toString()));
        const message =
          typeof record.msg === 'string' ? record.msg : 'SDK diagnostic';
        const problem = diagnosticIssue(message);
        if (problem && !stopped())
          issue(
            problem,
            false,
            MESSAGE_SCOPED_ISSUES.has(problem)
              ? diagnosticScope(
                  record.key !== null && typeof record.key === 'object'
                    ? (record.key as Record<string, unknown>).remoteJid
                    : undefined,
                )
              : undefined,
          );
        // msg can itself interpolate identifiers/errors; fields and arbitrary text stay private.
        const level =
          typeof record.level === 'number' ? record.level : undefined;
        observability.record('diagnostic', {
          label: 'sdk',
          ...(problem ? { issue: problem } : {}),
        });
        writeDiagnostic({ level, message: sdkDiagnostic(message, problem) });
        next();
      } catch (error) {
        next(
          error instanceof Error ? error : new Error('Diagnostic write failed'),
        );
      }
    },
  });
  // Once its budget is spent, the census returns the SDK logger to `warn`, which also
  // stops the SDK from serializing every stanza for its trace.
  const census =
    frames &&
    frameCensus(frames, undefined, () => {
      logger.level = 'warn';
    });
  const logger = census
    ? pino(
        {
          // The census reads the SDK's `xml send` trace; every other sub-warn record is dropped.
          level: 'trace',
          hooks: {
            logMethod(args, method, level) {
              if (level >= 40) return method.apply(this, args);
              const first: unknown = args[0];
              if (
                first &&
                typeof first === 'object' &&
                (first as { msg?: unknown }).msg === 'xml send'
              )
                census.outbound((first as { xml?: unknown }).xml);
            },
          },
        },
        diagnostics,
      )
    : pino({ level: 'warn' }, diagnostics);
  return { logger, census };
}
