import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from './page.ts';
import { until } from './until.ts';

const song = readFileSync(
  join(import.meta.dirname, '../../crates/fictional-server/media/song.mp3'),
  'base64',
);

/**
 * The system's dialog cannot be used from here, so the files come as if it had given them. Like a
 * person, it waits for the button: until the chat is read, the app takes no file.
 */
export async function choose(
  page: Page,
  input: string,
  files: readonly string[],
  /** Of each photo, in pixels: half as high. */
  width = 2000,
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
    (input, files, song, width) => {
      const canvas = document.createElement('canvas');
      Object.assign(canvas, { width, height: width / 2 });
      const photo = atob(canvas.toDataURL('image/png').split(',')[1]!);
      const bytes = (text: string) =>
        Uint8Array.from(text, (byte) => byte.charCodeAt(0));
      const given = new DataTransfer();
      for (const name of files)
        given.items.add(
          name.endsWith('.png')
            ? new File([bytes(photo)], name, { type: 'image/png' })
            : name.endsWith('.mp3')
              ? new File([bytes(atob(song))], name, { type: 'audio/mpeg' })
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
    song,
    width,
  );
}

/** The same, for documents with these bytes. */
export async function chooseDocuments(
  page: Page,
  files: readonly { name: string; type?: string; bytes: Buffer | string }[],
): Promise<void> {
  await page.run(
    (files) => {
      const given = new DataTransfer();
      for (const { name, type, bytes } of files)
        given.items.add(
          new File(
            [Uint8Array.from(atob(bytes), (byte) => byte.charCodeAt(0))],
            name,
            { type },
          ),
        );
      const box = document.querySelector<HTMLInputElement>(
        'input[aria-label="Escolher: Documento"]',
      )!;
      box.files = given.files;
      box.dispatchEvent(new Event('change', { bubbles: true }));
    },
    files.map(({ name, type = '', bytes }) => ({
      name,
      type,
      bytes: Buffer.from(bytes).toString('base64'),
    })),
  );
}
