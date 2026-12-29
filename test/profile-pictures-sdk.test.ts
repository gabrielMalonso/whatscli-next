import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BinaryNode } from 'baileys';
import { GROUP, jids, offlineSdk, T0 } from './sdk-shapes/harness.js';

// What src/profile-pictures.ts takes for granted of the pinned SDK, which updates by itself.

const answer = (node: BinaryNode, content: BinaryNode[]): BinaryNode => ({
  tag: 'iq',
  attrs: { id: node.attrs.id!, type: 'result', from: 's.whatsapp.net' },
  content,
});

test('the pinned SDK tells a refused picture, no answer and an address apart', async () => {
  const sdk = await offlineSdk();
  try {
    let reply: 'url' | 'refused' | 'silence' = 'url';
    let asked: BinaryNode | undefined;
    sdk.respond((node) => {
      if (node.attrs.xmlns !== 'w:profile:picture') return undefined;
      asked = node;
      if (reply === 'silence') return { tag: 'fictional', attrs: {} };
      return answer(node, [
        reply === 'url'
          ? {
              tag: 'picture',
              attrs: { type: 'preview', url: 'https://pps.whatsapp.net/x' },
            }
          : { tag: 'error', attrs: { code: '404', text: 'item-not-found' } },
      ]);
    });
    const read = (jid: string) =>
      sdk.run(() => sdk.sock.profilePictureUrl(jid, 'preview', 20_000));
    assert.equal(await read(jids.anaPn), 'https://pps.whatsapp.net/x');
    reply = 'refused';
    await assert.rejects(
      read(jids.anaPn),
      (error: { data?: unknown }) => error.data === 404,
    );
    reply = 'silence';
    await assert.rejects(
      read(jids.anaPn),
      (error: { data?: unknown }) => typeof error.data !== 'number',
    );

    // The token of a person goes with the question; the account's own never does.
    reply = 'url';
    const token = { token: Buffer.from('fictional'), timestamp: String(T0) };
    sdk.store.tctoken = { [jids.anaLid]: token, [jids.meLid]: token };
    const sentToken = () =>
      Boolean((asked!.content as BinaryNode[])[0]!.content);
    await read(jids.anaPn);
    assert.equal(sentToken(), true);
    for (const own of [jids.phonePn, jids.meLid]) {
      await read(own);
      assert.equal(sentToken(), false);
    }
  } finally {
    await sdk.close();
  }
});

test('the pinned SDK hands over the notice about the own picture, of which it tells nothing', async () => {
  const sdk = await offlineSdk();
  try {
    const seen: BinaryNode[] = [];
    sdk.sock.ws.on('CB:notification,type:account_sync', (node: BinaryNode) =>
      seen.push(node),
    );
    await sdk.receive({
      tag: 'notification',
      attrs: {
        id: 'one',
        from: jids.phonePn,
        type: 'account_sync',
        t: String(T0),
      },
      content: [{ tag: 'picture', attrs: {} }],
    });
    assert.equal(seen.length, 1);
    assert.ok(!sdk.events.some(({ event }) => event === 'contacts.update'));
  } finally {
    await sdk.close();
  }
});

test('the pinned SDK says whose picture changed or was taken off', async () => {
  const sdk = await offlineSdk();
  try {
    const notice = (id: string, tag: 'set' | 'delete', jid: string) =>
      sdk.receive({
        tag: 'notification',
        attrs: { id, from: jid, type: 'picture', t: String(T0) },
        content: [{ tag, attrs: { jid, id: '1' } }],
      });
    await notice('one', 'set', jids.anaLid);
    await notice('two', 'delete', GROUP);
    assert.deepEqual(
      sdk.events
        .filter(({ event }) => event === 'contacts.update')
        .flatMap(({ data }) => data),
      [
        { id: jids.anaLid, imgUrl: 'changed' },
        { id: GROUP, imgUrl: 'removed' },
      ],
    );
  } finally {
    await sdk.close();
  }
});
