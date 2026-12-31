/** Runs a program and gives what it said. It fails when the program does. */
export type Ask = (
  file: string,
  args: string[],
) => { stdout: string; stderr: string };

/** What Gatekeeper says of a file that was downloaded. */
function assess(ask: Ask, path: string, ...how: string[]): void {
  const { stderr } = ask('/usr/sbin/spctl', [
    ...['--assess', '--verbose=2', ...how, path],
  ]);
  if (!/: accepted\nsource=Notarized Developer ID\n/.test(stderr))
    throw new Error(`Gatekeeper would not open ${path}`);
}

export const assessApp = (ask: Ask, app: string): void =>
  assess(ask, app, '--type', 'execute');

export const assessImage = (ask: Ask, image: string): void =>
  assess(
    ask,
    image,
    ...['--type', 'open', '--context', 'context:primary-signature'],
  );
