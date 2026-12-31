import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { history, openChat } from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

/** The page of the agents, as soon as everything they did is there. */
async function openAgents(page: Page): Promise<void> {
  await page.click('button', /^Agentes/);
  await page.find('dialog', 'Agentes');
  await until('all that agents did', async () => !(await page.sees('Lendo…')));
}

/** Where the row of a field is, or the first one that begins on screen. */
const placeOf = (page: Page, key: string | null = null) =>
  page.run((key) => {
    const area = document.querySelector('.agents .area')!;
    const { top } = area.getBoundingClientRect();
    for (const row of area.querySelectorAll<HTMLElement>('li:has(.bubble)')) {
      const at = row.getBoundingClientRect().top - top;
      if (key === null ? at > 0 : row.dataset.key === key)
        return { key: row.dataset.key!, at };
    }
    return null;
  }, key);

scenario(
  'a message of an agent opens where it was written, and the page comes back as it was, also as agents go on',
  async (world) => {
    for (const account of world.accounts) await account.order('agents 60');
    const page = await world.open();
    await page.resize(1100, 800);
    await openAgents(page);
    // An account that shows nothing says why.
    await page.see(world.stopped);

    const wheel = async (pixels: number) => {
      const area = await page.run(() =>
        document.querySelector('.agents .area')!,
      );
      await page.wheel(area, pixels);
    };
    await wheel(2500);
    await until('the words on screen', () =>
      page.run(() => {
        const [...words] = document.querySelectorAll('.agents .wrote');
        return (
          words.length > 0 && words.every((one) => one.textContent !== '…')
        );
      }),
    );
    const before = (await until('a field', () => placeOf(page)))!;
    const text = await page.run((key) => {
      const row = document.querySelector(`[data-key="${CSS.escape(key)}"]`)!;
      const bubble = row.querySelector('.bubble')!;
      bubble.setAttribute('aria-label', 'escolhida');
      return bubble.querySelector('.wrote')!.textContent!;
    }, before.key);
    await page.click('button', 'escolhida');
    // In its place, with the list beside it.
    assert.ok(
      await page.run(() => {
        const [list, pane] = ['.list', '.reading-pane'].map((part) =>
          document.querySelector(part)!.getBoundingClientRect(),
        );
        return list!.width > 0 && list!.right <= pane!.left;
      }),
    );
    const messages = await history(page);
    await page.see(text, messages);

    // Meanwhile an agent writes, in the account on screen and in the other one.
    for (const [index, account] of world.accounts.entries())
      await account.agentSends(
        `120255501${index ? '51' : '01'}@s.whatsapp.net`,
        'Mais uma, inventada',
      );
    await page.click('button', 'Voltar aos agentes');
    const same = async () => {
      const now = await placeOf(page, before.key);
      return !!now && Math.abs(now.at - before.at) <= 1;
    };
    await until('the field where it was', same);
    // The page hears late of its own scroll: a row came above meanwhile, and nobody moved.
    await page.run(() => {
      const area = document.querySelector('.agents .area')!;
      new MutationObserver(() =>
        area.dispatchEvent(new Event('scroll')),
      ).observe(area, { childList: true, subtree: true });
    });
    const [account] = world.accounts;
    // To someone else, so that it is a row of its own.
    await account.agentSends('12025550103@s.whatsapp.net', 'E outra, agora');
    await until('the page to hear of it', () =>
      account.commands.some(({ key }) => key === 'agente-E outra, agora'),
    );
    await page.drawn();
    // The page puts it back in the frame of the change, and a look can come right before that.
    await until('what is read, still where it was', same);

    await wheel(-20_000);
    // Below what needs the person, which can fill the window: a row far from there is not drawn.
    await wheel(600);
    await page.see('E outra, agora');
    await page.press('Escape');
    await page.gone('dialog', 'Agentes');
    // The arrow that led back is gone too, and the keyboard goes to the text of the chat once the
    // app hears that the window closed, which is a moment after it is gone.
    await until('the keyboard in the text of the chat', () =>
      page.run(() => document.activeElement!.matches('.composer textarea')),
    );
  },
);

scenario(
  'a send that nobody confirmed calls the person until they see it, and is kept as seen without a word of it',
  async (world) => {
    const [account, other] = world.accounts;
    await account.order('agents 6');
    await other.order('idle');
    const page = await world.open();
    await page.click('button', 'Agentes, algo precisa de você');
    await page.click('button', 'Precisa de você');
    await page.see('Não confirmada');
    await page.see('Respondeu');
    // Only the one that nobody confirmed asks because of a message.
    await page.run(() =>
      document
        .querySelector('.agents .bubble.doubt')!
        .setAttribute('aria-label', 'escolhida'),
    );
    await page.click('button', 'escolhida');
    await until('the conversation', () => history(page));
    await page.click('button', 'Voltar aos agentes');
    const { agentsSeen } = JSON.parse(
      readFileSync(world.preferences, 'utf8'),
    ) as { agentsSeen: Record<string, number> };
    const asked = account.commands.filter(
      ({ command }) => command === 'request',
    );
    assert.equal(Object.keys(agentsSeen).length, 1);
    assert.ok(!asked.some(({ key }) => String(key) in agentsSeen));
    // It stays where it was until the person looks elsewhere.
    await page.click('button', 'Tudo');
    await page.click('button', 'Precisa de você');
    await page.see('Respondeu');
    assert.ok(!(await page.sees('Não confirmada')));

    // Another chat of the list leads back nowhere.
    await page.run(() =>
      document
        .querySelector('.agents .bubble')!
        .setAttribute('aria-label', 'outra'),
    );
    await page.click('button', 'outra');
    await page.find('button', 'Voltar aos agentes');
    await openChat(page, 'Clube do Balão');
    await page.gone('button', 'Voltar aos agentes');
  },
);
