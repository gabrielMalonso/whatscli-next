import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { read, shortcut } from './emojis.ts';
import { Typed } from './faces.ts';

/** A text box as a person uses it: each key is a change of its own. */
class Box {
  text = '';
  caret = 0;
  readonly typed = new Typed();

  change(kind: string, came: string | null, text: string, caret: number) {
    this.text = text;
    this.caret = caret;
    this.typed.heard(text, caret, kind, came);
  }
  put(kind: string, came: string, told: string | null = came) {
    const { text, caret } = this;
    const next = text.slice(0, caret) + came + text.slice(caret);
    this.change(kind, told, next, caret + came.length);
  }
  type(text: string) {
    for (const key of text)
      if (key === '\n') this.put('insertLineBreak', key, null);
      else this.put('insertText', key);
  }
  back() {
    const { text, caret } = this;
    const next = text.slice(0, caret - 1) + text.slice(caret);
    this.change('deleteContentBackward', null, next, caret - 1);
  }
  get ended() {
    return this.typed.ended()?.emoji ?? null;
  }
}
const after = (text: string): string | null => {
  const box = new Box();
  box.type(text);
  return box.ended;
};

test('a face becomes an emoji when its word ends, with a space or a new line', () => {
  for (const [text, emoji] of [
    [':) ', '🙂'],
    ['oi :-) ', '🙂'],
    ['ah :(\n', '🙁'],
    ["ah :'( ", '😢'],
    // As macOS bends it.
    ['ah :’( ', '😢'],
    ['ah <3 ', '❤️'],
    ['`isto` :D ', '😃'],
    ['```\nisto\n``` :D ', '😃'],
  ] as const)
    assert.equal(after(text), emoji, text);
  // Not before: it can be the start of something else.
  assert.equal(after('oi :D'), null);
  // The word of before does not count again.
  assert.equal(after(':)  '), null);
});

test('nothing changes inside a word, an hour, a link, a number or code', () => {
  for (const text of [
    '10:30 ',
    'http://exemplo.com ',
    'c:/ ',
    'http:/ ',
    'oi:) ',
    '(:) ',
    ':)) ',
    '10<3 ',
    '`se :) ',
    '```\nse :) ',
    'constructor ',
  ])
    assert.equal(after(text), null, text);
});

test('what was pasted stays, also when the person goes on typing', () => {
  const box = new Box();
  box.type('oi ');
  box.put('insertFromPaste', ':)');
  box.type(' ');
  assert.equal(box.ended, null);
  assert.equal(box.typed.leaving(), null);
  box.type(';) ');
  assert.equal(box.ended, '😉');
  // Half of each is not typed either.
  box.put('insertFromPaste', ':');
  box.type(') ');
  assert.equal(box.ended, null);
});

test('after an undo the same face stays as it was typed, and another one changes', () => {
  const box = new Box();
  box.type('oi :) ');
  assert.equal(box.ended, '🙂');
  box.change('insertText', '🙂', 'oi 🙂 ', 5);
  assert.equal(box.ended, null);
  box.change('historyUndo', null, 'oi :) ', 6);
  assert.equal(box.ended, null);
  assert.equal(box.typed.leaving(), null);
  box.back();
  box.type(' ');
  assert.equal(box.ended, null);
  box.type(':) ');
  assert.equal(box.ended, '🙂');
});

test('a face is found after a mistake, an accent, and in the middle of the text', () => {
  const box = new Box();
  box.type('oi :9');
  box.back();
  box.type(') ');
  assert.equal(box.ended, '🙂');
  // macOS bends the quote once the word goes on.
  box.type(" :'(");
  box.change('insertReplacementText', '’', 'oi :)  :’(', 9);
  box.caret = 10;
  box.type(' ');
  assert.equal(box.ended, '😢');
  box.change('deleteWordBackward', null, 'oi :) ', 6);
  // The quote waits for the next key on a Brazilian keyboard.
  box.type(':');
  box.put('insertCompositionText', "'");
  box.change('deleteCompositionText', null, 'oi :) :', 7);
  box.put('insertFromComposition', "'(");
  box.type(' ');
  assert.equal(box.ended, '😢');
  box.caret = 3;
  box.type('<3 ');
  assert.equal(box.ended, '❤️');
});

test('a face still changes when the next key is faster, but not once the text is another', () => {
  const box = new Box();
  box.type(':) ');
  const face = box.typed.ended()!;
  box.type('oi');
  assert.ok(box.typed.holds(face, box.text));
  box.put('insertFromPaste', 'x');
  assert.ok(!box.typed.holds(face, box.text));
});

test('the last face changes as the message leaves, but not in another text', () => {
  const box = new Box();
  box.type('tchau :)');
  const face = box.typed.leaving()!;
  assert.deepEqual(face, { from: 6, to: 8, emoji: '🙂' });
  assert.ok(box.typed.holds(face, box.text));
  // The box can have got the draft of another chat.
  assert.ok(!box.typed.holds(face, 'outro :)'));
  box.text = 'outro :)';
  box.caret = 8;
  box.type(' ');
  assert.equal(box.ended, null);
});

test('every face is an emoji of the app, and none is in the way of what looks for them', () => {
  const book = read(readFileSync('src/emoji/emoji.txt', 'utf8'));
  for (const face of ":) :( ;) :D :P :p :O :o :* :| :/ :'( <3 </3".split(' ')) {
    const emoji = after(`${face} `);
    assert.equal(book.of(emoji ?? '')?.text, emoji, face);
    // Two letters open the suggestions.
    assert.ok((shortcut(face, face.length)?.query.length ?? 0) < 2, face);
  }
});

test('a name that is chosen from a list keeps the face that it has', () => {
  const box = new Box();
  box.type('Oi, ');
  box.put('insertText', '@~Maria <3 ');
  assert.equal(box.ended, null);
  // Not at the end of the text that leaves either, without the space.
  box.back();
  assert.equal(box.typed.leaving(), null);
  box.type(' vem :) ');
  assert.equal(box.ended, '🙂');
});
