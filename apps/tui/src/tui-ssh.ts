import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, posix } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { CommandError } from '../../../src/errors.js';
import { socketPath } from '../../../src/paths.js';

const retryMs = 3000;
const openMs = 15000;

/** Arguments that forward only the runtime's private socket, without a shell or agent. */
export function tunnelArguments(
  host: string,
  local: string,
  remote: string,
): string[] {
  return [
    '-N',
    '-T',
    '-a',
    '-x',
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=10',
    '-o',
    'ServerAliveInterval=10',
    '-o',
    'ServerAliveCountMax=3',
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    'StreamLocalBindUnlink=yes',
    '-o',
    'StreamLocalBindMask=0177',
    '-L',
    `${local}:${remote}`,
    '--',
    host,
  ];
}

/** The remote Linux data directory of an account, as the CLI there resolves it. */
export function remoteDirectory(host: string, account: string): string {
  const { status, stdout } = spawnSync(
    'ssh',
    [
      '-T',
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=10',
      '--',
      host,
      'printf %s "${XDG_STATE_HOME:-$HOME/.local/state}"',
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  );
  if (status !== 0 || !isAbsolute(stdout))
    throw new CommandError(
      'PRECONDITION_FAILED',
      `Não foi possível entrar em ${host} por SSH sem senha.`,
    );
  return posix.join(stdout, 'whatscli-next', 'accounts', account.toLowerCase());
}

/**
 * Makes a remote runtime's socket reachable in a private local directory, and
 * reconnects while open. The remote runtime keeps being the only writer.
 */
export async function openTunnel(
  host: string,
  remote: string,
): Promise<{ directory: string; close: () => void }> {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), 'whatscli-tui-'));
  const args = tunnelArguments(
    host,
    socketPath(directory),
    posix.join(remote, 'control.sock'),
  );
  let child: ChildProcess | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const connect = () => {
    child = spawn('ssh', args, { stdio: 'ignore' });
    let ended = false;
    const again = () => {
      if (ended || closed) return;
      ended = true;
      timer = setTimeout(connect, retryMs);
    };
    child.on('error', again);
    child.on('exit', again);
  };
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    child?.kill();
    rmSync(directory, { recursive: true, force: true });
  };
  // The tunnel must not outlive the program, however it ends.
  process.once('exit', close);
  connect();
  const deadline = Date.now() + openMs;
  while (!existsSync(socketPath(directory))) {
    if (Date.now() > deadline) {
      close();
      throw new CommandError(
        'TIMEOUT',
        `O túnel SSH até ${host} não abriu em ${openMs / 1000} segundos.`,
      );
    }
    await sleep(50);
  }
  return { directory, close };
}
