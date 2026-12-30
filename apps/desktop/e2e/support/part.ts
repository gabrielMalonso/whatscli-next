/**
 * CI gives each machine a part of the scenarios, such as `2/8` in WHATSCLI_E2E_PART. The scenarios
 * of one file go to different machines, because one file alone can take minutes, and each file
 * starts at another machine. Every scenario is in exactly one part, whatever its name or its file.
 */
export function inPart(
  part: string | undefined,
  file: number,
  scenario: number,
): boolean {
  if (!part) return true;
  const [, machine, machines] = /^([1-9]\d*)\/([1-9]\d*)$/.exec(part) ?? [];
  if (!machine || Number(machine) > Number(machines) || file < 0)
    throw new Error(`WHATSCLI_E2E_PART: ${part} is not a part of the tests`);
  return (file + scenario) % Number(machines) === Number(machine) - 1;
}
