import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { leaves, pulled } from './drag.ts';
import { Toasts } from './toasts.ts';

function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const toasts = new Toasts();
  const undone: string[] = [];
  return {
    toasts,
    undone,
    pass: (ms: number) => t.mock.timers.tick(ms),
    texts: () => toasts.snapshot().map(({ text }) => text),
    did: (text: string, name?: string) =>
      toasts.done({
        account: '1',
        text,
        name,
        undo: () => undone.push(name ?? text),
      }),
  };
}

test('the time of what passes stops while someone reads, and goes on from there', (t) => {
  const { toasts, did, pass, texts } = setup(t);
  did('Arquivada');
  pass(5000);
  toasts.pause(true);
  pass(60_000);
  // One that comes meanwhile waits too.
  toasts.done({ account: '1', text: 'Copiado' });
  pass(60_000);
  assert.deepEqual(texts(), ['Arquivada', 'Copiado']);
  toasts.pause(false);
  pass(999);
  assert.deepEqual(texts(), ['Arquivada', 'Copiado']);
  pass(1);
  assert.deepEqual(texts(), ['Copiado']);
  // Again, and it has only what was left.
  toasts.pause(true);
  toasts.pause(false);
  pass(1500);
  assert.deepEqual(texts(), []);
});

test('several stay together, each with its own time and its own "Desfazer"', (t) => {
  const { toasts, undone, did, pass, texts } = setup(t);
  did('Arquivada', 'Ana');
  pass(3000);
  const endOfBeto = did('Arquivada', 'Beto');
  did('Arquivada', 'Caio');
  const [ana, beto, caio] = toasts.snapshot();
  beto!.undo!();
  // Once.
  beto!.undo!();
  assert.deepEqual(undone, ['Beto']);
  endOfBeto();
  assert.deepEqual(toasts.snapshot(), [ana, caio]);
  pass(3000);
  assert.deepEqual(toasts.snapshot(), [caio]);
  ana!.undo!();
  assert.deepEqual(undone, ['Beto']);
  pass(3000);
  assert.deepEqual(texts(), []);
});

test('what one offers to do is of it alone: once, and it goes with the click', (t) => {
  const { toasts, pass, texts } = setup(t);
  const shown: string[] = [];
  const offer = (name: string) =>
    toasts.done({
      account: '1',
      text: 'Foto baixada',
      action: { label: 'Mostrar', run: () => shown.push(name) },
    });
  offer('a');
  offer('b');
  pass(5000);
  const [first] = toasts.snapshot();
  assert.equal(texts().length, 2);
  first!.action!.run();
  first!.action!.run();
  assert.deepEqual(shown, ['a']);
  assert.equal(texts().length, 1);
  pass(1000);
  assert.deepEqual(texts(), []);
});

test('a problem stays until it is closed, and the same one again comes to the front', (t) => {
  const { toasts, pass, texts } = setup(t);
  const warn = (text: string, account = '1') =>
    toasts.say({ account, kind: 'error', text });
  warn('Um');
  warn('Dois');
  warn('Um');
  warn('Um', '2');
  pass(3_600_000);
  assert.deepEqual(texts(), ['Dois', 'Um', 'Um']);
  toasts.close(toasts.snapshot()[0]!.id);
  assert.deepEqual(texts(), ['Um', 'Um']);
});

test('the same words again have all their time, and the first ones no longer take them back', (t) => {
  const { toasts, pass, texts } = setup(t);
  const end = toasts.done({ account: '1', text: 'Copiado' });
  const [{ id } = { id: 0 }] = toasts.snapshot();
  pass(2000);
  toasts.done({ account: '1', text: 'Copiado' });
  assert.deepEqual(
    toasts.snapshot().map((toast) => toast.id),
    [id],
  );
  end();
  pass(2000);
  assert.deepEqual(texts(), ['Copiado']);
  pass(500);
  assert.deepEqual(texts(), []);
});

test('a toast leaves to either side and to its edge, by how far or how fast, and never by a click', () => {
  assert.deepEqual(pulled({ x: -30, y: 9 }, true, 1), { x: -30, y: 0 });
  assert.deepEqual(pulled({ x: 9, y: 30 }, false, 1), { x: 0, y: 30 });
  // Away from its edge it hardly follows.
  const up = pulled({ x: 0, y: -300 }, false, 1);
  assert.ok(up.y < 0 && up.y > -20);
  assert.deepEqual(pulled({ x: 0, y: -300 }, false, -1), { x: 0, y: -300 });

  assert.ok(leaves({ x: -45, y: 0 }, 1, 5000));
  assert.ok(leaves({ x: 20, y: 0 }, 1, 100));
  assert.ok(!leaves({ x: 20, y: 0 }, 1, 5000));
  assert.ok(leaves({ x: 0, y: 45 }, 1, 5000));
  assert.ok(leaves({ x: 0, y: -45 }, -1, 5000));
  assert.ok(!leaves(up, 1, 10));
  assert.ok(!leaves({ x: 3, y: 0 }, 1, 5));
});
