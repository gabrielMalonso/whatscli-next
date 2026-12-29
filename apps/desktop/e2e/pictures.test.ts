import assert from 'node:assert/strict';
import type { Account } from './support/account.ts';
import {
  chooseAccount,
  fits,
  openChat,
  seesLast,
} from './support/conversation.ts';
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
    await page.resize(1300, 800);
    const asked = () =>
      new Set(
        account.commands.flatMap(({ command, jids }) =>
          command === 'profile-pictures' ? (jids as string[]) : [],
        ),
      );
    await until('pictures in the list', async () => {
      const { count, whole } = await drawn(page, '#chats');
      return count > 2 && whole;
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

/** Where the rows of the messages are, how high, and where their pictures and bubbles begin. */
const rowsOf = (page: Page) =>
  page.run(() =>
    [...document.querySelectorAll<HTMLElement>('.entry')].map((row) => {
      const [face, bubble] = ['.avatar', '.bubble'].map((part) =>
        row.querySelector(`:scope > ${part}`)?.getBoundingClientRect(),
      );
      const { top, height } = row.getBoundingClientRect();
      return {
        place: [top, height, bubble?.left, bubble?.top, bubble?.width].join(),
        own: row.matches('.own, .agent'),
        named: row.querySelector(':scope > .bubble > .author') !== null,
        left: bubble?.left,
        // No face comes from the page as null.
        face: face && {
          alike:
            row.querySelector(':scope > .avatar')!.classList[1] ===
            row.querySelector('.author')!.classList[1],
          x: face.left + face.width / 2,
          y: face.top + face.height / 2,
          inside: face.left >= 0 && face.bottom <= top + height,
          beside:
            Math.abs(face.top - bubble!.top) < 1 && face.right < bubble!.left,
        },
      };
    }),
  );

scenario(
  'in a group, who wrote has a picture beside the first message, which moves nothing as it comes',
  async (world) => {
    const [account] = world.accounts;
    // From the start: the list has some of the same people.
    const release = account.holdAnswersTo('profile-pictures');
    const page = await world.open();
    await page.resize(480, 900);
    await account.receive('Clube', 'Cheguei no galpão');
    await account.receive('Clube', 'Oi');
    await openChat(page, 'Clube do Balão');
    await seesLast(page, 'Oi');
    await until(
      'the names',
      async () => !(await page.sees('Carregando o nome')),
    );
    const before = await rowsOf(page);
    assert.equal((await drawn(page, '.entries')).count, 0);
    release();
    await until('the pictures', async () => {
      const { count, whole } = await drawn(page, '.entries');
      return count > 1 && whole;
    });
    const rows = await rowsOf(page);
    assert.deepEqual(
      rows.map(({ place }) => place),
      before.map(({ place }) => place),
    );
    // Where the name is, and nowhere else. The others keep its room.
    const received = rows.filter(({ own }) => !own);
    assert.deepEqual(
      rows.map(({ face }) => Boolean(face)),
      rows.map(({ named }) => named),
    );
    assert.ok(received.some(({ named }) => !named));
    assert.equal(new Set(received.map(({ left }) => left)).size, 1);
    for (const { face } of received)
      if (face)
        assert.deepEqual(
          [face.beside, face.inside, face.alike],
          [true, true, true],
        );
    await fits(page);

    // Two clicks on it are beside the message.
    const { x, y } = rows.findLast(({ face }) => face)!.face!;
    await page.clickAt(Math.round(x), Math.round(y), 2);
    await page.see(
      'Que horas a loja fecha hoje?',
      await page.find('group', 'Respondendo a Astronauta Pipoca'),
    );

    await page.click('button', 'Voltar');
    await openChat(page, 'Capitão Cenoura');
    assert.ok((await rowsOf(page)).every(({ face }) => !face));
  },
);

/** What the bar draws of an account, by a word of its name. */
const tile = (page: Page, name: string) =>
  page.run((name) => {
    const button = [...document.querySelectorAll('.account')].find((one) =>
      one.getAttribute('title')?.startsWith(name),
    )!;
    const place = button.querySelector('.tile')!.getBoundingClientRect();
    const image = button.querySelector('img');
    const drawn = image?.naturalWidth ? image.getBoundingClientRect() : null;
    /** Whether nothing covers its middle. */
    const inSight = (which: string) => {
      const element = button.querySelector(which);
      if (!element) return false;
      const { left, top, width, height } = element.getBoundingClientRect();
      const over = document.elementFromPoint(
        left + width / 2,
        top + height / 2,
      );
      return element.contains(over);
    };
    return {
      picture: drawn && image!.src,
      whole:
        drawn?.width === place.width &&
        drawn.height === place.height &&
        drawn.top === place.top &&
        drawn.left === place.left,
      letters: button.querySelector('.account-picture')!.textContent,
      count: inSight('.unread'),
      state: inSight('.sign'),
    };
  }, name);

scenario(
  'the bar shows the picture of each account, under its count and its state, or its initials',
  async (world) => {
    const page = await world.open();
    const [first, second] = world.accounts;
    const pictureOf = async (name: string) => (await tile(page, name)).picture;
    await until('the picture', () => pictureOf(first.name));
    const { picture, ...rest } = await tile(page, first.name);
    assert.deepEqual(rest, {
      whole: true,
      letters: 'LE',
      count: true,
      state: true,
    });
    // One without a picture, and one that nothing answers for.
    for (const [name, letters] of [
      [second.name, 'OE'],
      [world.stopped, 'PE'],
    ] as const) {
      const other = await tile(page, name);
      assert.deepEqual([other.picture, other.letters], [null, letters]);
    }

    // The sign of an account beside each chat keeps the letters.
    await chooseAccount(page, 'Todas as contas');
    await until('the signs', () =>
      page.run(() => document.querySelectorAll('#chats .whose').length > 0),
    );
    assert.equal(
      await page.run(() => document.querySelectorAll('.whose img').length),
      0,
    );

    // The last one known stays without the runtime, and another takes its place.
    const down = async (account: Account) => {
      await account.down();
      await page.find('button', new RegExp(`^${account.name}, Desconectada`));
    };
    await down(first);
    assert.equal(await pictureOf(first.name), picture);
    await first.order('face 2');
    await second.order('face 1');
    await down(second);
    await first.up();
    await second.up();
    await until('the other picture', async () => {
      const now = await pictureOf(first.name);
      return now && now !== picture;
    });
    await until('one where there was none', () => pictureOf(second.name));
    await first.order('face');
    await down(first);
    await first.up();
    await until('the letters', async () => !(await pictureOf(first.name)));
  },
);
