import assert from 'node:assert/strict';
import { openChat } from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

/** The pictures inside `box` that are drawn, and whether each covers its place exactly. */
const drawn = (page: Page, box: string) =>
  page.run((box) => {
    const images = [
      ...document.querySelectorAll<HTMLImageElement>(`${box} .avatar > img`),
    ].filter(({ naturalWidth }) => naturalWidth);
    return {
      count: images.length,
      whole: images.every((image) => {
        const [one, other] = [image, image.parentElement!].map((element) =>
          element.getBoundingClientRect(),
        );
        return (
          one!.top === other!.top &&
          one!.left === other!.left &&
          one!.width === other!.width &&
          one!.height === other!.height
        );
      }),
    };
  }, box);

scenario(
  'profile pictures take the place of the initials, and only those on screen are asked for',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await page.resize(1300, 640);
    const asked = () =>
      new Set(
        account.commands.flatMap(({ command, jids }) =>
          command === 'profile-pictures' ? (jids as string[]) : [],
        ),
      );
    await until('pictures in the list', async () => {
      const { count, whole } = await drawn(page, '#chats');
      return count > 3 && whole;
    });
    const first = asked().size;
    assert.ok(first < 16, `${first} asked for`);
    // Who has none keeps the initials.
    assert.ok(
      await page.run(() =>
        [...document.querySelectorAll('#chats .avatar')].some(
          (avatar) => !avatar.querySelector('img') && avatar.textContent,
        ),
      ),
    );
    const scroll = (to: number) =>
      page.run((to) => {
        document.querySelector('#chats')!.scrollTop = to;
      }, to);
    await scroll(1e6);
    await until('the last ones', () => asked().size > first);
    await scroll(0);

    await openChat(page, 'Clube do Balão');
    await until(
      'the picture of the group',
      async () => (await drawn(page, '.conversation > header')).count === 1,
    );
    await page.click('button', 'Clube do Balão');
    await page.see('Grupo · 12 membros');
    await until('in the panel, and its members', async () => {
      const [card, members] = [
        await drawn(page, '.panel .card'),
        await drawn(page, '.panel .members'),
      ];
      return card.count === 1 && members.count > 0 && members.whole;
    });

    await page.press('Control', 'k');
    await until('in the search window', async () => {
      const { count, whole } = await drawn(page, '.finder');
      return count > 0 && whole;
    });
  },
);

scenario(
  'with an older runtime the initials stay, and it is asked once',
  async (world) => {
    const [account] = world.accounts;
    await account.order('older');
    const page = await world.open();
    const asked = () =>
      account.commands.filter(({ command }) => command === 'profile-pictures')
        .length;
    await until('the question', () => asked() === 1);
    await openChat(page, 'Clube do Balão');
    await page.click('button', 'Clube do Balão');
    await page.see('Grupo · 12 membros');
    assert.equal(asked(), 1);
    assert.equal((await drawn(page, 'body')).count, 0);
  },
);
