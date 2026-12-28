import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ReadStream, WriteStream } from 'node:tty';
import test from 'node:test';
import { CommandError } from '../src/errors.js';
import { runTui, leaveTerminal } from '../src/tui.js';
import { parseInput } from '../src/tui-input.js';
import { Model, ownKey } from '../src/tui-model.js';
import type { TuiCall, TuiCommand } from '../src/tui-model.js';
import { textWidth, wrapSpans } from '../src/tui-screen.js';
import { tunnelArguments } from '../src/tui-ssh.js';
import { render } from '../src/tui-view.js';
import { demoCall, demoNow, group, marina } from './fixtures/tui-demo.js';
import { publicResponse } from './fixtures/responses.js';

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

async function open(call: TuiCall = demoCall) {
  const commands: TuiCommand[] = [];
  const model = new Model(
    (command) => {
      commands.push(command);
      return call(command);
    },
    () => {},
    () => demoNow,
  );
  await model.refresh();
  const screen = (width = 150, height = 44) => {
    const view = render(model, width, height, 'exemplo', new Date(demoNow));
    model.showing(view.shown);
    return view;
  };
  screen();
  await settle();
  const press = (keys: string) => {
    for (const event of parseInput(keys, true).events)
      if (event.type !== 'mouse') model.input(event, 10);
  };
  return { model, commands, screen, press };
}

test('conversations, bubbles and agent-sent messages are shown, and reading sends nothing', async () => {
  const { model, commands, screen, press } = await open();
  const text = screen().canvas.plain().join('\n');
  assert.match(text, /Entregas da semana +16:35/);
  assert.match(text, /Otávio: Terminei a Vila Nova/);
  assert.match(text, /Combinado: quinta, entre 9h e 11h\. .*agente {2}16:03/);
  // The same account wrote this one on a phone.
  assert.match(text, /portaria avisada\./);
  assert.doesNotMatch(text, /agente {2}16:30/);
  assert.equal(model.current?.jid, marina);
  press('\x1b[B');
  await settle();
  assert.equal(model.current?.jid, group);
  press('\x0f');
  await settle();
  const agents = screen(190).canvas.plain().join('\n');
  assert.match(agents, /O que os agentes fizeram/);
  assert.match(agents, /Arquivou/);
  assert.match(agents, /Marcou como lida/);
  assert.ok(
    commands.every(({ command }) =>
      ['status', 'chats', 'messages', 'contact', 'events', 'request'].includes(
        command,
      ),
    ),
  );
});

test('an unchanged journal costs one read per refresh', async () => {
  const { model, commands } = await open();
  await settle();
  commands.length = 0;
  await model.refresh();
  assert.deepEqual(commands, [{ command: 'events', after: 0, tail: 1 }]);
});

test('Enter sends once with an own key and shows the message as written here', async () => {
  const { model, commands, screen, press } = await open();
  press('\roi, tudo certo?');
  assert.equal(commands.filter(({ command }) => command === 'send').length, 0);
  press('\r\r');
  await settle();
  const sends = commands.filter((command) => command.command === 'send');
  assert.equal(sends.length, 1);
  assert.ok(sends[0]!.key.startsWith(ownKey));
  assert.equal(sends[0]!.jid, marina);
  assert.equal(sends[0]!.text, 'oi, tudo certo?');
  assert.equal(model.draft, '');
  assert.deepEqual(model.outbox, []);
  const text = screen().canvas.plain().join('\n');
  assert.equal(text.match(/oi, tudo certo\? {2}16:42/g)?.length, 1);
  assert.ok(!model.agentAttempts.some(({ key }) => key.startsWith(ownKey)));
});

test('an unconfirmed send stays marked and is never repeated', async () => {
  for (const code of ['TIMEOUT', 'PROTOCOL', 'LOCAL_STATE'] as const) {
    const { model, commands, screen, press } = await open(async (command) => {
      if (command.command === 'send') throw new CommandError(code, 'x');
      return demoCall(command);
    });
    press('\rmensagem incerta\r');
    await settle();
    await model.refresh(true);
    assert.equal(
      commands.filter(({ command }) => command === 'send').length,
      1,
    );
    assert.equal(model.outbox[0]?.state, 'uncertain');
    assert.equal(model.draft, '');
    assert.match(screen().canvas.plain().join('\n'), /Não confirmada/);
  }
});

test('a refused or offline send keeps the text to try again', async () => {
  const refused = await open(async (command) =>
    command.command === 'send'
      ? { ok: false, code: 'PRECONDITION_FAILED', error: 'mapping conflict' }
      : demoCall(command),
  );
  refused.press('\rguarde isto\r');
  await settle();
  assert.equal(refused.model.draft, 'guarde isto');
  assert.deepEqual(refused.model.outbox, []);
  assert.match(refused.model.notice ?? '', /Não enviada/);

  const offline = await open(async (command) => ({
    ...(await demoCall(command)),
    connection: 'offline',
  }));
  offline.press('\rguarde isto\r');
  await settle();
  assert.equal(offline.model.draft, 'guarde isto');
  assert.ok(!offline.commands.some(({ command }) => command === 'send'));
});

test('a paste with line breaks is text, and each chat keeps its draft', async () => {
  const { model, commands, press } = await open();
  press('\x1b[200~linha um\nlinha dois\r\n\x1b[201~');
  assert.equal(model.draft, 'linha um\nlinha dois\n');
  press('\x1b[13;2ufim\x1b[1;3D\x7f');
  assert.equal(model.draft, 'linha um\nlinha dois\nfim');
  assert.ok(!commands.some(({ command }) => command === 'send'));
  model.act({ do: 'open', jid: group });
  assert.equal(model.draft, '');
  model.act({ do: 'open', jid: marina });
  assert.equal(model.draft, 'linha um\nlinha dois\nfim');
});

test('names and messages cannot control the terminal', async () => {
  const hostile = '\x1b]0;tomado\x07\x1b[2J\u202eMal\nicioso';
  const { screen } = await open(async (command) => {
    const response = await demoCall(command);
    if (command.command === 'chats')
      return publicResponse(
        (response.data as object[]).map((chat) => ({
          ...chat,
          name: hostile,
          contact: null,
        })),
      );
    if (command.command === 'messages')
      return publicResponse(
        (response.data as object[]).map((message) => ({
          ...message,
          text: hostile,
        })),
      );
    return response;
  });
  const { canvas } = screen();
  // eslint-disable-next-line no-control-regex
  assert.doesNotMatch(canvas.plain().join(''), /[\x00-\x1f\u202e]/);
  assert.match(canvas.plain().join('\n'), /Mal icioso/);
});

test('every row is exactly as wide as the window at any size', async () => {
  const { model, screen } = await open();
  for (const agents of [false, true])
    for (const focus of ['list', 'search', 'composer'] as const)
      for (const [width, height] of [
        [20, 5],
        [44, 16],
        [80, 24],
        [96, 30],
        [150, 44],
        [220, 60],
      ] as const) {
        Object.assign(model, { agents, focus });
        const { canvas, cursor } = screen(width, height);
        for (const row of canvas.plain()) assert.equal(textWidth(row), width);
        if (cursor) assert.ok(cursor.x < width && cursor.y < height);
      }
});

test('text wraps at spaces, splits long words and never exceeds the width', () => {
  const lines = (text: string, width: number) =>
    wrapSpans([{ text }], width).map((row) =>
      row.map((span) => span.text).join(''),
    );
  assert.deepEqual(lines('um dois três', 7), ['um dois', 'três']);
  assert.deepEqual(lines('abcdefghij', 4), ['abcd', 'efgh', 'ij']);
  assert.deepEqual(lines('a\n\nb', 4), ['a', '', 'b']);
  for (const line of lines('👩‍👩‍👧 família 👋🏽 ótima '.repeat(9), 11))
    assert.ok(textWidth(line) <= 11);
});

test('input split across chunks, mouse and modified keys decode', () => {
  const first = parseInput('é\x1b[20');
  assert.equal(first.events.length, 1);
  assert.equal(first.rest, '\x1b[20');
  const paste = parseInput(`${first.rest}0~a\nb\x1b[201~`);
  assert.deepEqual(paste.events, [{ type: 'paste', text: 'a\nb' }]);
  assert.equal(parseInput('\x1b').rest, '\x1b');
  const names = (data: string) =>
    parseInput(data, true).events.map((event) =>
      event.type === 'key'
        ? `${event.ctrl ? '^' : ''}${event.alt ? '!' : ''}${event.shift ? '+' : ''}${event.name}`
        : event.type === 'mouse'
          ? `${event.action} ${event.x},${event.y}`
          : event.text,
    );
  assert.deepEqual(names('\x1b'), ['escape']);
  assert.deepEqual(names('\x1b[13;2u\n\x0b\x1b\x7f'), [
    '+enter',
    '+enter',
    '^k',
    '!backspace',
  ]);
  assert.deepEqual(names('\x1b[<0;5;7M\x1b[<0;5;7m\x1b[<64;1;1M'), [
    'press 4,6',
    'up 0,0',
  ]);
});

test('an unreachable runtime is explained and recovers', async () => {
  let down = true;
  const { model, screen } = await open(async (command) => {
    if (down) throw new CommandError('NOT_RUNNING', 'x');
    return demoCall(command);
  });
  assert.match(screen().canvas.plain().join('\n'), /Nenhum runtime rodando/);
  down = false;
  await model.refresh();
  assert.match(screen().canvas.plain().join('\n'), /Marina Duarte/);
});

test('closing restores the terminal', async () => {
  let written = '';
  const modes: boolean[] = [];
  const input = Object.assign(new EventEmitter(), {
    isTTY: true,
    isRaw: false,
    setRawMode: (raw: boolean) => modes.push(raw),
    setEncoding() {},
    resume() {},
    pause() {},
  });
  const output = Object.assign(new EventEmitter(), {
    isTTY: true,
    columns: 120,
    rows: 30,
    destroyed: false,
    write(data: string, done?: () => void) {
      written += data;
      done?.();
      return true;
    },
  });
  const running = runTui({
    call: demoCall,
    label: 'exemplo',
    input: input as unknown as ReadStream,
    output: output as unknown as WriteStream,
    now: () => demoNow,
  });
  await settle();
  input.emit('data', 'q');
  await running;
  assert.ok(written.endsWith(leaveTerminal));
  assert.deepEqual(modes, [true, false]);
  assert.equal(input.listenerCount('data'), 0);
});

test('the SSH tunnel forwards only the private socket and treats the host as a name', () => {
  const args = tunnelArguments('-oProxyCommand=x', '/l/s', '/r/s');
  assert.deepEqual(args.slice(-4), [
    '-L',
    '/l/s:/r/s',
    '--',
    '-oProxyCommand=x',
  ]);
  assert.ok(args.includes('StreamLocalBindMask=0177'));
});
