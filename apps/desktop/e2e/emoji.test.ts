import assert from 'node:assert/strict';
import type { Page } from './support/page.ts';
import { changed, emoji, foreign, isKey, someEmoji } from './support/emoji.ts';
import { chooseAccount, findChat } from './support/conversation.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

/** On Linux WebKit draws them as ©, ® and ™, which are letters of the app. */
const signs = ['©\ufe0f', '®\ufe0f', '™\ufe0f'];

/** The window is drawn before the large font is there. */
const seesFonts = (page: Page) =>
  until('the fonts', () =>
    page.run(() =>
      Array.from(document.fonts).every(({ status }) => status === 'loaded'),
    ),
  );

scenario(
  'every emoji is drawn by the app, and none by the system',
  async (world) => {
    const page = await world.open();
    await seesFonts(page);
    assert.ok(emoji.length > 5000);
    assert.deepEqual(await page.run(foreign, emoji, '--font', signs), []);
    // The digit of 1️⃣ is there a letter of the system: `src/fonts/README.md` says so.
    const inCode = emoji.filter((one) => !isKey(one));
    assert.deepEqual(await page.run(foreign, inCode, '--font-code', signs), []);
    assert.deepEqual(await page.run(changed, someEmoji), []);
  },
);

scenario(
  'the list counts its lines again when the emoji come after it',
  async (world) => {
    const [account, second] = world.accounts;
    // One more each time: for some, the width of the system's emoji gives one line, and ours two.
    const names = ['Fada', 'Capitão', 'Homem', 'Clube', 'Dona', 'Astronauta'];
    for (const [index, name] of names.entries())
      await account.receive(name, '😂'.repeat(11 + index));
    const page = await world.open();
    await page.resize(960, 900);
    await seesFonts(page);
    await chooseAccount(page, second.name);
    // As on a slow disk: the list comes while the font is still on its way.
    await page.run(() => {
      const sheet = Array.from(document.styleSheets).find(({ cssRules }) =>
        Array.from(cssRules).some((rule) => rule instanceof CSSFontFaceRule),
      )!;
      const at = Array.from(sheet.cssRules).findIndex((rule) =>
        /font-family: "?App Emoji"?;/.test(rule.cssText),
      );
      const { cssText } = sheet.cssRules[at]!;
      sheet.deleteRule(at);
      const ready = new Promise<void>((done) => {
        addEventListener(
          'font-comes',
          () => {
            sheet.insertRule(cssText, at);
            const all = Array.from(document.fonts, (face) => face.load());
            void Promise.all(all).then(() => done());
          },
          { once: true },
        );
      });
      Object.defineProperties(document.fonts, {
        status: { value: 'loading' },
        ready: { value: ready },
      });
    });
    await chooseAccount(page, account.name);
    await findChat(page, /^Fada/);
    const heights = () =>
      page.run(() =>
        Array.from(
          document.querySelectorAll<HTMLElement>('.row'),
          (row) => `${row.offsetTop} ${row.offsetHeight}`,
        ),
      );
    await page.drawn();
    const early = await heights();
    assert.ok(early.length > names.length);
    await page.run(() => dispatchEvent(new Event('font-comes')));
    await until(
      'other lines',
      async () => String(await heights()) !== String(early),
    );
    const counted = await heights();
    // Any class of the root element makes the list measure again.
    await page.run(() => document.documentElement.classList.add('any'));
    await page.drawn();
    assert.deepEqual(await heights(), counted);
  },
);
