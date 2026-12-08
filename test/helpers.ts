import { execFile } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { promisify } from 'node:util';

const runFile = promisify(execFile);

/** Create a private temporary directory and automatically clean it up when the test finishes. */
export function tempDir(t: TestContext, prefix = 'whatscli-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  chmodSync(dir, 0o700);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Run the compiled CLI against a data directory and parse its JSON stdout. */
export async function runCli(
  directory: string | undefined,
  args: readonly string[],
  options: { timeout?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<{ code: number; result: Record<string, unknown>; stderr: string }> {
  const cliArgs =
    directory === undefined
      ? ['dist/src/cli.js', ...args]
      : ['dist/src/cli.js', '--data-dir', directory, ...args];
  try {
    const { stdout, stderr } = await runFile(process.execPath, cliArgs, {
      timeout: options.timeout ?? 15000,
      env: options.env ?? process.env,
    });
    return {
      code: 0,
      result: JSON.parse(stdout) as Record<string, unknown>,
      stderr,
    };
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'stdout' in error &&
      typeof error.stdout === 'string' &&
      error.stdout.trim()
    ) {
      const failed = error as {
        code?: number;
        stdout: string;
        stderr?: string;
      };
      return {
        code: typeof failed.code === 'number' ? failed.code : 1,
        result: JSON.parse(failed.stdout) as Record<string, unknown>,
        stderr: failed.stderr ?? '',
      };
    }
    throw error;
  }
}
