import type { Page } from './page.ts';
import { until } from './until.ts';

/**
 * The system's dialog cannot be used from here, so the files come as if it had given them. Like a
 * person, it waits for the button: until the chat is read, the app takes no file.
 */
export async function choose(
  page: Page,
  input: string,
  files: readonly string[],
): Promise<void> {
  await until('the button that attaches', () =>
    page.run((input) => {
      const button = document
        .querySelector(`input[aria-label="${input}"]`)
        ?.closest('span')?.previousElementSibling;
      return button instanceof HTMLButtonElement && !button.disabled;
    }, input),
  );
  await page.run(
    (input, files) => {
      const canvas = document.createElement('canvas');
      Object.assign(canvas, { width: 2000, height: 1000 });
      const photo = atob(canvas.toDataURL('image/png').split(',')[1]!);
      const bytes = Uint8Array.from(photo, (byte) => byte.charCodeAt(0));
      const given = new DataTransfer();
      for (const name of files)
        given.items.add(
          name.endsWith('.png')
            ? new File([bytes], name, { type: 'image/png' })
            : new File([`de ${name}`], name, { type: 'text/plain' }),
        );
      const box = document.querySelector<HTMLInputElement>(
        `input[aria-label="${input}"]`,
      )!;
      box.files = given.files;
      box.dispatchEvent(new Event('change', { bubbles: true }));
    },
    input,
    files,
  );
}
