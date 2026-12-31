import assert from 'node:assert/strict';
import { openChat, seesLast } from './support/conversation.ts';
import { scenario } from './support/scenario.ts';

scenario(
  "WhatsApp's own chat opens, and nobody writes or marks there",
  async (world) => {
    const page = await world.open();
    await page.resize(960, 640);
    const [account] = world.accounts;
    const text = 'Seu código inventado mudou de lugar';
    await account.order(`official ${text}`);
    await openChat(page, 'WhatsApp');
    await seesLast(page, text);
    await page.see('Só o WhatsApp escreve nesta conversa.');
    assert.equal(
      await page.run(() => document.querySelector('.composer textarea')),
      null,
    );
    // The open chat is the one that the mouse is over.
    assert.equal(
      await page.run(() => document.querySelector('.row:hover .acts')),
      null,
    );
    // Longer than it takes to read a chat that is on screen.
    await new Promise((done) => setTimeout(done, 1000));
    assert.deepEqual([account.seen, account.actions], [[], []]);
    assert.equal(
      await page.run(() => document.querySelector('[role=alert]')),
      null,
    );
  },
);
