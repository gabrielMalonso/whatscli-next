#!/usr/bin/env node
import { basename, isAbsolute } from 'node:path';
import { parseArgs } from 'node:util';
import { CommandError, errorResponse } from '../../../src/errors.js';
import { expectedAccount } from '../../../src/identity.js';
import { dataDirectory, socketPath } from '../../../src/paths.js';
import { rpc } from '../../../src/rpc.js';
import { runTui } from './tui.js';
import { openTunnel, remoteDirectory } from './tui-ssh.js';

process.umask(0o077);

const help = `Uso: whatscli-tui [--account NOME | --data-dir CAMINHO] [--ssh HOST] [--expect-account NUMERO] [--no-notifications]

Mostra as conversas de um runtime que já está rodando. Não inicia nem encerra o runtime.
Com --ssh, o runtime está em HOST (Linux) e CAMINHO é um caminho absoluto de lá.
Avisa no terminal quando chega mensagem em conversa direta, sem mostrar o texto; --no-notifications desliga.
Também aceita WHATSCLI_ACCOUNT, WHATSCLI_DATA_DIR e WHATSCLI_EXPECT_ACCOUNT.
`;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      account: { type: 'string' },
      'data-dir': { type: 'string' },
      'expect-account': { type: 'string' },
      ssh: { type: 'string' },
      'no-notifications': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    process.stdout.write(help);
    return;
  }
  // A selector flag replaces both environment selectors, as in the CLI.
  const chosen =
    values.account !== undefined || values['data-dir'] !== undefined;
  const account = chosen
    ? values.account
    : process.env.WHATSCLI_ACCOUNT || undefined;
  const path = chosen
    ? values['data-dir']
    : process.env.WHATSCLI_DATA_DIR || undefined;
  const expect =
    values['expect-account'] ??
    (process.env.WHATSCLI_EXPECT_ACCOUNT || undefined);
  const expected = expect === undefined ? undefined : expectedAccount(expect);
  // Also validates the selectors.
  const local = dataDirectory({ account, path });
  const label = account?.toLowerCase() ?? (path ? basename(path) : 'padrão');
  let tunnel: Awaited<ReturnType<typeof openTunnel>> | undefined;
  if (values.ssh !== undefined) {
    if (account === undefined && (path === undefined || !isAbsolute(path)))
      throw new CommandError(
        'INVALID_ARGUMENT',
        'Com --ssh, use --account ou um --data-dir absoluto.',
      );
    process.stderr.write(`Conectando a ${values.ssh}…\n`);
    tunnel = await openTunnel(
      values.ssh,
      path ?? remoteDirectory(values.ssh, account!),
    );
  }
  const directory = tunnel?.directory ?? local;
  socketPath(directory);
  try {
    await runTui({
      label,
      notifications: !values['no-notifications'],
      call: (command) =>
        rpc(
          directory,
          command,
          ['send', 'react', 'archive', 'mark-read'].includes(command.command)
            ? undefined
            : 8000,
          undefined,
          false,
          expected,
        ),
    });
  } finally {
    tunnel?.close();
  }
}

main().then(
  // A command still waiting for its answer must not keep the program open.
  () => process.exit(),
  (error: unknown) => {
    process.stderr.write(
      `${error instanceof TypeError ? 'Opção inválida. Veja --help.' : errorResponse(error).error}\n`,
    );
    process.exit(1);
  },
);
