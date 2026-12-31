import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';

/** Each is the first of its own group, so what it starts ends with it. */
const running = new Set<ChildProcess>();

function kill(child: ChildProcess): void {
  try {
    // The screen removes its own socket from /tmp when it is asked to end.
    const screen = child.spawnfile === 'Xvfb';
    process.kill(-child.pid!, screen ? 'SIGTERM' : 'SIGKILL');
  } catch {
    // The whole group ended by itself.
  }
  running.delete(child);
}

process.on('exit', () => running.forEach(kill));
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
  process.on(signal, () => process.exit(1));

/** Programs of one test. Nothing of them outlives it, also when it fails or is stopped. */
export class Processes {
  private readonly mine: ChildProcess[] = [];
  /** What they wrote, for the log of a failure. */
  log = '';

  /** `output` is all that it wrote so far, to standard output or to descriptor 3. */
  start(
    file: string,
    parameters: readonly string[],
    env: NodeJS.ProcessEnv,
    cwd?: string,
  ): { pid: number; write: (line: string) => void; output: () => string } {
    const child = spawn(file, parameters, {
      env,
      cwd,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
    });
    running.add(child);
    this.mine.push(child);
    let output = '';
    const name = file.split('/').at(-1);
    const note = (text: string) => (this.log += `[${name}] ${text}\n`);
    child.on('error', (error) => note(error.message));
    child.on('exit', (code, signal) => note(`ended: ${signal ?? code}`));
    child.stdin!.on('error', () => {});
    for (const stream of [child.stdout!, child.stdio[3] as typeof child.stdout])
      stream!.on('data', (data) => (output += data));
    child.stderr!.on('data', (data) => note(String(data).trimEnd()));
    return {
      pid: child.pid!,
      write: (line) => child.stdin!.write(`${line}\n`),
      output: () => {
        if (child.exitCode !== null || child.signalCode !== null)
          throw new Error(`${name} ended`);
        return output;
      },
    };
  }

  end(): void {
    this.mine.toReversed().forEach(kill);
  }
}
