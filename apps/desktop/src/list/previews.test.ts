import assert from 'node:assert/strict';
import { test } from 'node:test';
import { preview, readFound, readLatest } from './previews.ts';
import { readPage } from './rows.ts';

const chat = (extra: object = {}) =>
  readPage([
    {
      jid: '1@g.us',
      name: 'Clube',
      pending: {},
      activity: { timestamp: 100 },
      lastMessage: { id: 'm', fromMe: false, contentType: 'conversation' },
      ...extra,
    },
  ]).rows[0]!;
const message = (extra: object = {}) => ({
  id: 'm',
  fromMe: false,
  participant: '7@lid',
  timestamp: 90,
  contentType: 'conversation',
  text: 'Vamos <b>já</b>',
  reactions: [],
  ...extra,
});
const line = (rows: object[], row = chat()) => {
  const result = preview(
    row,
    readLatest(rows, row),
    () => 'Dona Marmota',
    () => false,
  );
  return { ...result, text: result.text.map(({ text }) => text).join('') };
};

test('says who, the kind and the text, as text', () => {
  assert.equal(line([message()]).text, 'Dona: Vamos <b>já</b>');
  const file = { contentType: 'documentMessage', text: null };
  const named = line([message({ ...file, media: { fileName: 'a\nb.pdf' } })]);
  assert.deepEqual([named.icon, named.text], ['file', 'Dona: a b.pdf']);
  assert.equal(line([message(file)]).text, 'Dona: Documento');
  const gone = line([message({ deletion: { source: 'revoke' } })]);
  assert.deepEqual(
    [gone.icon, gone.note, gone.text],
    ['blocked', true, 'Dona: Mensagem apagada'],
  );
  // Deleted only for the account, it gives its place to the one before that shows.
  const here = {
    contentType: null,
    text: null,
    deletion: { source: 'messages.delete' },
  };
  const older = [
    message({
      id: 'l',
      contentType: 'reactionMessage',
      text: null,
      timestamp: 80,
    }),
    message({ ...here, id: 'k' }),
    message({ id: 'j', text: 'Antes', timestamp: 70 }),
  ];
  assert.equal(line([message(here), ...older]).text, 'Dona: Antes');
  assert.equal(line([message(here)]).text, '');
  const reaction = {
    id: 'r',
    contentType: 'reactionMessage',
    text: null,
    timestamp: 100,
  };
  assert.equal(
    line([message(reaction), message(here), ...older]).text,
    'Dona: Antes',
  );
  assert.equal(
    line([message({ contentType: null, text: null, stubType: 2 })]).text,
    'Dona: Aguardando esta mensagem',
  );
});

test('one to be seen once says the same as in the conversation, before and after it is read', () => {
  const notice = 'Visualização única · abra no celular';
  const bare = { contentType: null, text: null, viewOnce: true };
  const photo = {
    contentType: 'imageMessage',
    text: 'Legenda',
    media: { viewOnce: true },
  };
  for (const [said, icon, note] of [
    [bare, null, true],
    [photo, 'image', false],
  ] as const) {
    const read = line([message(said)]);
    assert.deepEqual(
      [read.text, read.icon, read.note],
      [`Dona: ${notice}`, icon, note],
    );
    const row = chat({ lastMessage: { id: 'm', fromMe: false, ...said } });
    const { text } = preview(
      row,
      undefined,
      () => '',
      () => false,
    );
    assert.deepEqual(text, [{ text: notice }]);
    // Else a search would show the caption around what it matched.
    assert.equal(readFound({ ...message(said), jid: row.jid })?.text, '');
  }
});

test('the row of a chat shows no ticks for a deleted message', () => {
  const own = { fromMe: true, status: 3 };
  const status = (extra: object) =>
    line(
      [message({ ...own, ...extra })],
      chat({ lastMessage: { id: 'm', ...own } }),
    ).status;
  assert.equal(status({}), 3);
  assert.equal(status({ deletion: { source: 'revoke' } }), null);
});

test('a pin of a message says who and when, and the chat keeps its place', () => {
  const pin = { id: 'p', timestamp: 500, contentType: 'pinInChatMessage' };
  const row = (extra: object = {}, last: object = {}) =>
    chat({ lastMessage: { ...pin, fromMe: false, ...last }, ...extra });
  const pinned = (extra: object = {}) =>
    message({ ...pin, text: null, pin: { value: true }, ...extra });
  const group = line([pinned(), message()], row());
  assert.deepEqual(
    [group.text, group.icon, group.note, group.status],
    ['Dona Marmota fixou uma mensagem.', null, false, null],
  );
  // Until it is read, and with a runtime that does not tell, it can be an unpin.
  assert.equal(line([], row()).text, '');
  for (const pin of [undefined, { value: false }])
    assert.equal(
      line([pinned({ pin })], row()).text,
      'Atualização da conversa',
    );
  assert.equal(
    line([pinned({ participant: null })], row()).text,
    'Alguém fixou uma mensagem.',
  );
  const own = line([pinned({ fromMe: true })], row({}, { fromMe: true }));
  assert.equal(own.text, 'Você fixou uma mensagem.');
  const person = row({ jid: '7@lid', name: 'Capitão Cenoura' });
  assert.equal(
    line([pinned({ participant: null })], person).text,
    'Capitão Cenoura fixou uma mensagem.',
  );

  assert.deepEqual([person.timestamp, person.shownAt], [100, 500]);
  // Something came after it that is not the last message, such as a reaction.
  const later = row({ activity: { timestamp: 900 } });
  assert.equal(later.shownAt, 900);
  const plain = { id: 'm', contentType: 'conversation', timestamp: 90 };
  assert.equal(chat({ lastMessage: plain }).shownAt, 100);
});

test('a reaction names its emoji and message only when that is proven', () => {
  const reaction = message({
    id: 'r',
    contentType: 'reactionMessage',
    text: null,
    timestamp: 100,
  });
  const mark = { emoji: '❤️', fromMe: false, sender: '7@lid', timestamp: 101 };
  assert.equal(
    line([reaction, message({ reactions: [mark] })]).text,
    'Dona reagiu com ❤️ a: "Vamos <b>já</b>"',
  );
  for (const reactions of [[], [{ ...mark, sender: '8@lid' }], [mark, mark]])
    assert.equal(
      line([reaction, message({ reactions })]).text,
      'Dona atualizou uma reação',
    );
});

test('a pending intent is shown unless something newer retired it', () => {
  const pending = { unread: { value: true }, archived: { value: true } };
  const asked = chat({ unread: false, archived: false, pending });
  assert.deepEqual([asked.unread, asked.archived], [true, true]);
  const retired = { unread: { value: true, superseded: true } };
  assert.equal(chat({ unread: false, pending: retired }).unread, false);
});

test('an identifier is never a title, and only a phone-number address gives a number', () => {
  const titles = ['9001@lid', '12025550101@s.whatsapp.net', '1@g.us'].map(
    (jid) => {
      const { title, named } = chat({ jid, name: null });
      return [title, named];
    },
  );
  assert.deepEqual(titles, [
    ['Contato sem nome', false],
    ['+1 202 555-0101', true],
    ['Grupo sem nome', false],
  ]);
});

test('the number of unread messages, only while the chat is unread', () => {
  const unread = (extra: object) => chat(extra).unreadMessages;
  const counted = { unread: true, unreadMessages: { count: 3 } };
  assert.deepEqual(unread(counted), { count: 3, more: false });
  assert.deepEqual(
    unread({ unread: true, unreadMessages: { count: 3, atLeast: true } }),
    { count: 3, more: true },
  );
  // Marked by hand, or by a runtime that does not count: the mark alone.
  assert.equal(unread({ unread: true }), null);
  assert.equal(unread({ unread: true, unreadMessages: { count: 0 } }), null);
  // Marked read, and WhatsApp did not say so yet.
  assert.equal(
    unread({ ...counted, pending: { unread: { value: false } } }),
    null,
  );
});

test('counts the files since the last own message, unless the row already says it', () => {
  const direct = chat({ jid: '1@lid' });
  const of = (types: string[], row = direct) =>
    readLatest(
      types.map((type, index) =>
        message({
          id: index ? `m${index}` : 'm',
          fromMe: type === 'own',
          contentType: type === 'own' ? 'conversation' : type,
        }),
      ),
      row,
    ).files;
  const [photo, voice, words] = [
    'imageMessage',
    'audioMessage',
    'conversation',
  ];
  assert.deepEqual(of([words, photo, photo, 'stickerMessage', 'own', voice]), {
    counts: { image: 2 },
    more: false,
  });
  assert.equal(of([photo, 'own', photo]), null);
  assert.equal(of(['own', photo]), null);
  assert.deepEqual(of([words, photo]), { counts: { image: 1 }, more: false });
  // All that were read are of the person, so there can be others before.
  assert.deepEqual(of([voice, ...Array<string>(19).fill(words)]), null);
  assert.deepEqual(of([words, voice, ...Array<string>(18).fill(words)]), {
    counts: { audio: 1 },
    more: true,
  });
  assert.equal(of([words, photo], chat()), null, 'not in a group');
});

test('until the messages are read, the list says what it knows', () => {
  const listed = (lastMessage: object) => {
    const row = chat({
      lastMessage: { id: 'm', fromMe: false, ...lastMessage },
    });
    const result = preview(
      row,
      undefined,
      () => 'Dona Marmota',
      () => false,
    );
    return result.text.map(({ text }) => text).join('');
  };
  const words = { contentType: 'conversation', text: 'Oi *você*' };
  assert.equal(listed(words), 'Oi você');
  assert.equal(listed({ contentType: 'imageMessage', text: null }), 'Foto');
  assert.equal(
    listed({ ...words, text: null, deletion: { source: 'revoke' } }),
    'Mensagem apagada',
  );
  // The one before takes the place of what was deleted only here.
  assert.equal(
    listed({ ...words, text: null, deletion: { source: 'messages.delete' } }),
    '',
  );
  assert.equal(listed({ contentType: null, text: null }), '');
  assert.equal(listed({ contentType: 'pinInChatMessage', text: null }), '');
});
