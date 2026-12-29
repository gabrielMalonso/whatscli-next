import type { Page } from './page.ts';

/** The system's dialog cannot be used from here, so the files come as if it had given them. */
export const choose = (page: Page, input: string, files: readonly string[]) =>
  page.run(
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
