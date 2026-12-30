import assert from 'node:assert/strict';
import type { USyncQuery } from 'baileys';

/** What WhatsApp says of a number: its word, or an error. Undefined is a user without an answer. */
export type Said = { jid: string; type?: string; error?: string };

/** The number that a query is about, after checking that it is only the question of `resolve`. */
export function askedPhone(query: USyncQuery): string {
  assert.deepEqual(
    query.protocols.map(({ name }) => name),
    ['contact'],
  );
  const user = query.protocols[0]!.getUserElement(query.users[0]!);
  assert.equal(query.users.length, 1);
  return String(user?.content);
}

/** The pinned SDK reads the nodes, as it does with those of WhatsApp. */
export const phoneAnswer = (
  query: USyncQuery,
  users: readonly Said[] | undefined,
) =>
  query.parseUSyncQueryResult(
    users && {
      tag: 'iq',
      attrs: { type: 'result' },
      content: [
        {
          tag: 'usync',
          attrs: {},
          content: [
            {
              tag: 'list',
              attrs: {},
              content: users.map(({ jid, type, error }) => ({
                tag: 'user',
                attrs: { jid },
                content: [
                  {
                    tag: 'contact',
                    attrs: type === undefined ? {} : { type },
                    content: error
                      ? [{ tag: 'error', attrs: { code: error, text: 'no' } }]
                      : [],
                  },
                ],
              })),
            },
          ],
        },
      ],
    },
  );
