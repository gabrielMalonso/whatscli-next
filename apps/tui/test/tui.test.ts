import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ReadStream, WriteStream } from 'node:tty';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { CommandError } from '../../../src/errors.js';
import { mouse, runTui, leaveTerminal, reportFocus } from '../src/tui.js';
import { parseInput } from '../src/tui-input.js';
import { Model, seekPages } from '../src/tui-model.js';
import { ownKey } from '../src/tui-journal.js';
import { quickEmoji } from '../src/tui-menu-items.js';
import { searchDelayMs } from '../src/tui-search.js';
import { excerpt } from '../src/tui-messages.js';
import { formatPhone, jidsOf, previewKey } from '../src/tui-chats.js';
import type {
  ChatRow,
  Message,
  TuiCall,
  TuiCommand,
} from '../src/tui-types.js';
import { Canvas, textWidth, wrapSpans } from '../src/tui-screen.js';
import { tunnelArguments } from '../src/tui-ssh.js';
import { render } from '../src/tui-view.js';
import {
  announcements,
  demoCall,
  demoNow,
  group,
  helena,
  helenaLid,
  helenaPn,
  marina,
} from './fixtures/tui-demo.js';
import {
  liveResponse,
  publicResponse,
} from '../../../test/fixtures/responses.js';

/** On a busy machine the time can pass before any drawing, so the event loop also turns. */
const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve, 20));
  for (let turn = 0; turn < 10; turn++)
    await new Promise((resolve) => setImmediate(resolve));
};
/** Until a rested search text was asked for and answered. */
const searched = () =>
  new Promise((resolve) => setTimeout(resolve, searchDelayMs + 50));

async function open(call: TuiCall = demoCall) {
  const commands: TuiCommand[] = [];
  const copied: string[] = [];
  const model = new Model(
    (command) => {
      commands.push(command);
      return call(command);
    },
    () => {},
    () => demoNow,
    (text) => copied.push(text),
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
      if (event.type !== 'mouse' && event.type !== 'focus')
        model.input(event, 10);
  };
  /** Right-clicks the drawn chat, or its message with this text. */
  const rightClick = (jid: string, text?: string) => {
    const view = screen();
    const hit = view.hits.find(
      ({ menu }) => menu?.chat.jid === jid && menu.message?.text === text,
    )!;
    mouse(model, view, {
      type: 'mouse',
      action: 'menu',
      x: hit.x,
      y: hit.y + (hit.h >> 1),
    });
  };
  const choose = (label: string) => {
    const index = model.menu!.items.findIndex((item) => item.label === label);
    model.act({ do: 'choose', index });
  };
  const labels = () => model.menu?.items.map(({ label }) => label);
  const changes = () =>
    commands.flatMap((command) =>
      command.command === 'archive' || command.command === 'mark-read'
        ? [command]
        : [],
    );
  return {
    model,
    commands,
    copied,
    screen,
    press,
    rightClick,
    choose,
    labels,
    changes,
  };
}

const parseKey = (keys: string) =>
  parseInput(keys, true).events[0] as Parameters<Model['input']>[0];

/** The demo with some fields of its chat rows replaced. */
const withChats =
  (patch: (jid: string) => object): TuiCall =>
  async (command) => {
    const response = await demoCall(command);
    return command.command === 'chats'
      ? {
          ...response,
          data: (response.data as { jid: string }[]).map((chat) => ({
            ...chat,
            ...patch(chat.jid),
          })),
        }
      : response;
  };

const accepted = (command: TuiCommand) =>
  publicResponse({
    request: { ...command, attempt: 'sdk-returned' },
    feedback: { latestIncomingChanged: false },
  });

test('conversations, bubbles and agent-sent messages are shown, and reading sends nothing', async () => {
  const { model, commands, screen, press } = await open();
  const text = screen().canvas.plain().join('\n');
  assert.match(text, /Entregas da semana +16:37/);
  assert.match(text, /Bruno reagiu com ✅ a: "Rota/);
  assert.match(text, /Combinado: quinta, entre 9h e 11h\. .*agente {2}16:03/);
  // Formatting marks are applied in the list and in quotes, not shown.
  assert.match(text, /na cor carvalho claro,/);
  assert.match(text, /▌ Tem 2,40 m de ponta/);
  // The marks that WhatsApp shows, each on its own message only.
  assert.match(text, /Encaminhada.*\n.*Consegui medir a parede/);
  assert.match(text, /saio às 13h.*Editada {2}\d\d:\d\d/);
  assert.equal(text.match(/Encaminhada|Editada/g)?.length, 2);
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

test('the list hides system-only chats and status posts, reading on past them', async () => {
  const { model, commands, screen, press } = await open();
  const pages = commands.filter(
    (command) => command.command === 'chats' && !command.unread,
  );
  // The first page of 100 rows is almost only hidden ones.
  assert.equal(pages.length, 2);
  assert.equal(model.chats.length, 12);
  assert.ok(model.chats.every(({ lastMessage }) => lastMessage));
  assert.match(screen().canvas.plain().join('\n'), /Não lidas 3/);
  for (const query of ['98765', 'status']) {
    press(`/${query}`);
    await settle();
    assert.deepEqual(model.visibleChats, []);
    press('\x1b');
  }
});

test('the unread chip has no number when a full page cannot prove it', async () => {
  const { model, screen } = await open(async (command) => {
    const response = await demoCall(command);
    if (command.command !== 'chats' || !command.unread) return response;
    const [row] = response.data as { jid: string }[];
    return publicResponse(
      Array.from({ length: 100 }, (_, index) => ({ ...row, jid: `${index}` })),
    );
  });
  assert.equal(model.unread, null);
  assert.match(screen().canvas.plain().join('\n'), /Não lidas {2}/);
});

/** Sets what the runtime knows of Helena's two JIDs, for one test. */
const pairing = (t: TestContext, pair: typeof helena.pair) => {
  helena.pair = pair;
  t.after(() => (helena.pair = 'joined'));
};

test('a reaction names its emoji and message only when one message proves them', async () => {
  const own = await open();
  assert.match(
    own.screen().canvas.plain().join('\n'),
    /Você reagiu com 👍 a: "Segue o/,
  );
  const unproven = await open(async (command) => {
    const response = await demoCall(command);
    if (command.command !== 'messages') return response;
    return publicResponse(
      (response.data as object[]).map((row) => ({ ...row, reactions: [] })),
    );
  });
  const text = unproven.screen().canvas.plain().join('\n');
  assert.match(text, /Você atualizou uma reação/);
  assert.match(text, /Bruno atualizou uma reação/);
});

test('phone numbers are grouped for display and still found by their digits', async () => {
  assert.equal(formatPhone('+5561990000101'), '+55 61 99000-0101');
  assert.equal(formatPhone('+556130000101'), '+55 61 3000-0101');
  assert.equal(formatPhone('+351912345678'), '+351912345678');
  const { model, press } = await open();
  for (const query of ['61990000101', '99000-0101', '+55 61 99000-0101']) {
    press(`/${query}`);
    await settle();
    assert.deepEqual(
      model.visibleChats.map(({ jid }) => jid),
      ['5561990000101@s.whatsapp.net'],
    );
    press('\x1b');
  }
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

test('what the desktop app sent is the owner’s, not an agent’s', async () => {
  const sentBy = (prefix: string) =>
    open(async (command) => {
      const response = await demoCall(command);
      if (command.command !== 'events') return response;
      const rows = response.data as { data: { key?: string } }[];
      const data = rows.map((row) =>
        row.data.key
          ? { ...row, data: { ...row.data, key: prefix + row.data.key } }
          : row,
      );
      return { ...response, data };
    });
  const bubble = /Combinado: quinta, entre 9h e 11h\. .*agente {2}16:03/;
  const agents = await sentBy('');
  assert.match(agents.screen().canvas.plain().join('\n'), bubble);
  assert.ok(agents.model.agentAttempts.length > 0);
  const app = await sentBy('whatscli-desktop-');
  assert.doesNotMatch(app.screen().canvas.plain().join('\n'), bubble);
  assert.deepEqual(app.model.agentAttempts, []);
});

test('the page of the agents has the older ones also when it opened before the runtime answered', async () => {
  let runs = false;
  const old = { kind: 'send', jid: marina, key: 'agent-old', messageId: 'OLD' };
  const rows = Array.from({ length: 150 }, (_, index) => ({
    ...{ sequence: index + 1, at: demoNow, kind: 'operation-attempt' },
    data: index ? { ...old, key: `agent-${index}`, messageId: null } : old,
  }));
  const { model, press } = await open(async (command) => {
    if (!runs) throw new CommandError('NOT_RUNNING', 'x');
    if (command.command !== 'events' || command.kind !== 'operation-attempt')
      return demoCall(command);
    return liveResponse(
      rows
        .filter(({ sequence }) => sequence > command.after)
        .slice(command.tail ? -command.tail : 0)
        .slice(0, 100),
    );
  });
  press('\x0f');
  await settle();
  runs = true;
  await model.refresh(true);
  await settle();
  assert.equal(model.agentAttempts.length, 150);
  assert.equal(model.origin({ fromMe: true, id: 'OLD' }), 'agent');
});

test('a favorite sticker is of no chat, and the page of the agents shows it', async () => {
  const { screen, press } = await open(async (command) => {
    const response = await demoCall(command);
    if (command.command !== 'events') return response;
    const data = (response.data as { data: object }[]).map((row) => {
      const { jid: _jid, ...rest } = row.data as { jid?: string };
      return 'kind' in rest && rest.kind === 'archive'
        ? { ...row, data: { ...rest, kind: 'favorite-sticker' } }
        : row;
    });
    return { ...response, data };
  });
  press('\x0f');
  await settle();
  assert.match(
    screen(190).canvas.plain().join('\n'),
    /Figurinhas .*\n.*Favoritou uma figurinha/,
  );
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

test('an unconfirmed send leaves once the runtime lists its message', async () => {
  const { model, commands, screen, press } = await open(async (command) => {
    const response = await demoCall(command);
    // The tunnel fell after the runtime had received it.
    if (command.command === 'send') throw new CommandError('PROTOCOL', 'x');
    return response;
  });
  press('\rchegou mesmo assim\r');
  await settle();
  await model.refresh(true);
  assert.equal(commands.filter(({ command }) => command === 'send').length, 1);
  assert.deepEqual(model.outbox, []);
  const text = screen().canvas.plain().join('\n');
  assert.equal(text.match(/chegou mesmo assim/g)?.length, 2);
  assert.doesNotMatch(text, /Não confirmada/);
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
          : event.type === 'focus'
            ? `focus ${event.focused}`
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
  assert.deepEqual(
    names('\x1b[<2;5;7M\x1b[<2;5;7m\x1b[<35;6;8M\x1b[<1;1;1M\x1b[<65;1;1M'),
    ['menu 4,6', 'move 5,7', 'down 0,0'],
  );
  assert.deepEqual(names('\x1b[Ia\x1b[O\x1b[200~\x1b[I\x1b[201~'), [
    'focus true',
    'a',
    'focus false',
    '\x1b[I',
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

test('a menu choice sends one command, guarded by what was on screen when it opened', async () => {
  let incoming: string | null = 'FICTIONAL-SEEN';
  const { model, changes, screen, press, rightClick, choose, labels } =
    await open(async (command) =>
      command.command === 'archive' || command.command === 'mark-read'
        ? { ...accepted(command), connection: 'open' }
        : withChats(() => ({
            latestIncoming: incoming === null ? null : { id: incoming },
          }))(command),
    );
  rightClick(group);
  assert.equal(model.current?.jid, marina);
  assert.deepEqual(labels(), ['Marcar como lida', 'Arquivar']);
  // A message arrives while the menu is open: the guard stays the older one.
  incoming = 'FICTIONAL-NEWER';
  await model.refresh(true);
  screen();
  choose('Marcar como lida');
  await settle();
  incoming = null;
  await model.refresh(true);
  screen();
  // The same menu from the keyboard, for the selected chat.
  press('m\x1b[B\r');
  await settle();
  assert.deepEqual(
    changes().map(({ key: _key, ...command }) => command),
    [
      {
        command: 'mark-read',
        jid: group,
        value: true,
        ifLatestIncoming: 'FICTIONAL-SEEN',
      },
      {
        command: 'archive',
        jid: marina,
        value: true,
        ifLatestIncoming: null,
      },
    ],
  );
  const keys = changes().map(({ key }) => key);
  assert.ok(keys.every((key) => key.startsWith(ownKey)));
  assert.equal(new Set(keys).size, 2);
});

test('the menu offers what fits the state, on the exact chat, and copies only proven numbers', async () => {
  const { model, copied, rightClick, choose, labels, changes } = await open(
    withChats((jid) =>
      jid === marina
        ? { unread: false, archived: true }
        : jid === group
          ? { unread: null, archived: null }
          : {},
    ),
  );
  rightClick(marina);
  assert.deepEqual(labels(), [
    'Marcar como não lida',
    'Desarquivar',
    'Copiar número',
  ]);
  choose('Copiar número');
  assert.deepEqual(copied, ['+12025550101']);
  assert.equal(model.toast, 'Copiado');
  rightClick(group);
  assert.deepEqual(labels(), ['Marcar como lida', 'Arquivar']);
  model.closeMenu();
  rightClick('123450001@lid');
  assert.ok(!labels()?.includes('Copiar número'));
  model.closeMenu();
  assert.deepEqual(changes(), []);
  // A joined person's number is proven, whichever JID names the row.
  rightClick(helenaLid);
  choose('Copiar número');
  assert.deepEqual(copied.slice(1), ['+12025550109']);
});

test('refused and unconfirmed actions say so, change nothing and are never repeated', async () => {
  const outcomes: [TuiCall, RegExp][] = [
    ...Object.entries({
      'newer-incoming': /chegou mensagem nova/,
      'unavailable-incoming': /sem conteúdo/,
      'incomplete-message-key': /falta o autor/,
      'no-timestamped-message': /nenhuma mensagem com data/,
      'connection-not-open': /sem conexão/,
      'mapping-conflict': /em conflito/,
    }).map(([reason, expected]): [TuiCall, RegExp] => [
      async () => ({
        ok: false,
        code: 'PRECONDITION_FAILED',
        error: 'x',
        details: { reason },
      }),
      new RegExp(`Não deu para arquivar: .*${expected.source}`),
    ]),
    ...(['TIMEOUT', 'PROTOCOL', 'LOCAL_STATE'] as const).map(
      (code): [TuiCall, RegExp] => [
        async () => {
          throw new CommandError(code, 'x');
        },
        /Sem confirmação ao arquivar/,
      ],
    ),
    [
      async () =>
        publicResponse({ request: { attempt: 'uncertain' }, feedback: {} }),
      /Sem confirmação ao arquivar/,
    ],
  ];
  for (const [answer, expected] of outcomes) {
    const { model, changes, rightClick, choose, screen } = await open(
      (command) =>
        command.command === 'archive' ? answer(command) : demoCall(command),
    );
    rightClick(group);
    choose('Arquivar');
    await settle();
    await model.refresh(true);
    assert.equal(changes().length, 1);
    assert.match(model.notice ?? '', expected);
    assert.ok(model.chats.some(({ jid }) => jid === group));
    // Readable also with one pane, where the list has the notice.
    assert.match(screen(60, 30).canvas.plain().join('\n'), /arquivar/);
  }
  const offline = await open(async (command) => ({
    ...(await demoCall(command)),
    connection: 'offline',
  }));
  offline.rightClick(group);
  offline.choose('Arquivar');
  assert.deepEqual(offline.changes(), []);
  assert.match(offline.model.notice ?? '', /sem conexão/);
});

test('a pending intent shows in the list and the unread chip until it is superseded', async () => {
  const row = (chats: ChatRow[], jid: string) =>
    chats.find((chat) => chat.jid === jid);
  const pending = (value: boolean, superseded = false) => ({
    unread: null,
    unreadCount: null,
    archived: null,
    pending: {
      unread: {
        key: 'agent-1',
        value,
        ...(superseded ? { superseded: {} } : {}),
      },
      archived: { key: 'agent-2', value: false },
    },
  });
  const { model } = await open(
    withChats((jid) =>
      jid === group
        ? pending(false)
        : jid === marina
          ? pending(true)
          : jid === helenaLid
            ? pending(true, true)
            : {},
    ),
  );
  assert.equal(row(model.chats, group)?.unread, false);
  assert.equal(row(model.chats, marina)?.unread, true);
  assert.equal(row(model.chats, marina)?.archived, false);
  assert.equal(row(model.chats, helenaLid)?.unread, null);

  // The whole path over a runtime that keeps read marks pending.
  const demo = await open();
  demo.rightClick(group);
  demo.choose('Marcar como lida');
  await settle();
  demo.rightClick(helenaLid);
  demo.choose('Arquivar');
  await settle();
  const text = demo.screen().canvas.plain().join('\n');
  assert.match(text, /Não lidas 1/);
  assert.equal(row(demo.model.chats, group)?.unread, false);
  assert.ok(!row(demo.model.chats, helenaLid));
  assert.ok(
    !demo.model.agentAttempts.some(({ key }) => key.startsWith(ownKey)),
  );
  // An open chat the list no longer has keeps its state and guard current.
  demo.model.act({ do: 'open', jid: helenaLid });
  await settle();
  demo.rightClick(helenaLid);
  assert.equal(demo.labels()?.[1], 'Desarquivar');
  demo.choose('Desarquivar');
  await settle();
  assert.ok(row(demo.model.chats, helenaLid));
});

test('a reply sends the exact quote of a direct or group message, and a refused one is kept', async () => {
  const { model, commands, press, rightClick, choose, screen } = await open();
  const reply = async (jid: string, text: string) => {
    model.act({ do: 'open', jid });
    await settle();
    rightClick(jid, text);
    choose('Responder');
    assert.equal(model.focus, 'composer');
    const { id } = model.quote!;
    press('certo\r');
    await settle();
    assert.equal(model.quote, null);
    const sent = commands.findLast((command) => command.command === 'send');
    return { id, quote: sent?.quote };
  };
  const direct = await reply(marina, 'Boa tarde! Consegui medir a parede');
  assert.deepEqual(direct.quote, { id: direct.id, fromMe: false });
  const own = await reply(marina, 'Combinado: quinta, entre 9h e 11h.');
  assert.deepEqual(own.quote, { id: own.id, fromMe: true });
  const inGroup = await reply(group, 'Centro com trânsito parado');
  assert.deepEqual(inGroup.quote, {
    id: inGroup.id,
    fromMe: false,
    participant: '12025550107@s.whatsapp.net',
  });

  // The quote belongs to its chat; Esc or the cross cancels it.
  rightClick(group, 'Centro com trânsito parado');
  choose('Responder');
  assert.match(screen().canvas.plain().join('\n'), /▌ Bruno Sá .*✕/);
  model.act({ do: 'open', jid: marina });
  assert.equal(model.quote, null);
  model.act({ do: 'open', jid: group });
  assert.ok(model.quote);
  press('\x1b');
  assert.equal(model.quote, null);
  assert.equal(model.focus, 'composer');

  const refused = await open(async (command) =>
    command.command === 'send'
      ? { ok: false, code: 'PRECONDITION_FAILED', error: 'x' }
      : demoCall(command),
  );
  refused.rightClick(marina, 'Ótimo, muito obrigada!');
  refused.choose('Responder');
  refused.press('guarde isto\r');
  await settle();
  assert.equal(refused.model.draft, 'guarde isto');
  assert.equal(refused.model.quote?.text, 'Ótimo, muito obrigada!');
  assert.match(refused.model.notice ?? '', /não pode ser citada/);

  const unread = await open(async (command) =>
    command.command === 'send'
      ? {
          ok: false,
          code: 'PRECONDITION_FAILED',
          error: 'x',
          details: { reason: 'group-not-verified' },
        }
      : demoCall(command),
  );
  unread.model.act({ do: 'open', jid: group });
  await settle();
  unread.rightClick(group, 'Centro com trânsito parado');
  unread.choose('Responder');
  unread.press('chego já\r');
  await settle();
  assert.match(unread.model.notice ?? '', /não deu para verificar este grupo/);
});

test('a deleted last message is read again, though its chat keeps its time', () => {
  const last = { id: 'x', fromMe: false, contentType: 'conversation' };
  const chat = { timestamp: 1, lastMessage: last } as ChatRow;
  assert.notEqual(
    previewKey(chat),
    previewKey({ ...chat, lastMessage: { ...last, contentType: null } }),
  );
});

test('a reply is offered only where the runtime can quote', async () => {
  const deleted = { status: 'deleted', source: 'revoke', observedAt: 1 };
  const cases: [string, Partial<Message>, boolean][] = [
    [marina, {}, true],
    [marina, { deletion: deleted } as Partial<Message>, false],
    [marina, { stubType: 2, contentType: null, text: null }, false],
    ...[
      'imageMessage',
      'videoMessage',
      'ptvMessage',
      'audioMessage',
      'documentMessage',
      'stickerMessage',
      'lottieStickerMessage',
      'contactMessage',
      'contactsArrayMessage',
    ].map((contentType): [string, Partial<Message>, boolean] => [
      marina,
      { contentType, text: null } as Partial<Message>,
      true,
    ]),
    [marina, { contentType: 'conversation', text: null }, false],
    [marina, { contentType: 'locationMessage', text: null }, false],
    [marina, { editOf: { jid: marina, id: 'x', participant: null } }, false],
    // Stored under the number of a joined person: sends go to the LID.
    [helenaLid, { jid: helenaPn }, false],
    [helenaLid, {}, true],
    [helenaLid, { fromMe: true }, true],
    // Not a message of this chat, or not anymore.
    [marina, { jid: helenaLid }, false],
    [group, { fromMe: false, participant: null }, false],
    // An own message may carry this device's suffix, which no command takes.
    [group, { fromMe: true, participant: '1:39@s.whatsapp.net' }, true],
  ];
  for (const [jid, patch, expected] of cases) {
    const { model, labels } = await open();
    model.act({ do: 'open', jid });
    await settle();
    const message = {
      ...model.messages[0]!,
      jid,
      fromMe: false,
      participant: jid === group ? '12025550107@s.whatsapp.net' : null,
      ...patch,
    };
    model.openMenu({ chat: model.current!, message }, { x: 0, y: 0 });
    assert.equal(
      labels()?.includes('Responder') ?? false,
      expected,
      JSON.stringify([jid, patch]),
    );
  }
});

test('an open menu takes every key and click, and closes outside, on scroll or with its chat', async () => {
  const { model, press, screen, rightClick, changes, commands } = await open();
  const at = (action: 'press' | 'move' | 'up', x: number, y: number) =>
    mouse(model, screen(), { type: 'mouse', action, x, y });
  rightClick(group);
  press('q/1x\x1b[200~colado\x1b[201~\x0f\t');
  assert.ok(model.menu);
  assert.equal(model.current?.jid, marina);
  assert.deepEqual(
    [model.focus, model.query, model.draft, model.agents],
    ['list', '', '', false],
  );
  const item = screen().hits.findLast(({ action }) => action?.do === 'choose')!;
  at('move', item.x + 2, item.y);
  assert.equal(model.menu.selected, 1);
  press('\x1b');
  assert.equal(model.menu, null);
  rightClick(group);
  at('press', 10, 40);
  assert.equal(model.menu, null);
  assert.equal(model.current?.jid, marina);
  rightClick(group);
  at('up', 100, 20);
  assert.deepEqual([model.menu, model.scroll], [null, 0]);
  rightClick(group);
  model.chats = model.chats.filter(({ jid }) => jid !== group);
  screen();
  assert.equal(model.menu, null);
  rightClick(marina, 'Ótimo, muito obrigada!');
  model.messages = model.messages.filter(
    ({ text }) => text !== 'Ótimo, muito obrigada!',
  );
  screen();
  assert.equal(model.menu, null);
  assert.deepEqual(changes(), []);
  assert.ok(!commands.some(({ command }) => command === 'send'));
});

test('a menu is whole inside the window wherever it opens', async () => {
  const { model, screen } = await open();
  for (const [width, height] of [
    [44, 16],
    [70, 30],
    [96, 30],
    [150, 44],
  ] as const)
    for (const x of [0, 7, 20, 43, width - 1])
      for (const y of [0, 8, 13, height - 1]) {
        model.focus = 'list';
        model.openMenu({ chat: model.chats[0]! }, { x, y });
        const view = screen(width, height);
        const plain = view.canvas.plain();
        for (const row of plain) assert.equal(textWidth(row), width);
        for (const label of [
          'Marcar como não lida',
          'Arquivar',
          'Copiar número',
        ])
          assert.ok(plain.join('\n').includes(label), `${width} ${x},${y}`);
        for (const hit of view.hits.filter(
          ({ action }) => action?.do === 'choose',
        ))
          assert.ok(hit.x >= 0 && hit.x + hit.w <= width && hit.y < height - 1);
      }
});

test('copied text cannot end the clipboard sequence, and pointer motion is asked for only with a menu', async () => {
  const hostile = 'linha um\nlinha dois\x07\x1b]0;tomado\x07\x1b[2J';
  let written = '';
  const input = Object.assign(new EventEmitter(), {
    isTTY: true,
    isRaw: false,
    setRawMode() {},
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
    call: async (command) => {
      const response = await demoCall(command);
      return command.command === 'messages'
        ? {
            ...response,
            data: (response.data as object[]).slice(0, 1).map((row) => ({
              ...row,
              fromMe: false,
              quote: null,
              text: hostile,
            })),
          }
        : response;
    },
    label: 'exemplo',
    input: input as unknown as ReadStream,
    output: output as unknown as WriteStream,
    now: () => demoNow,
  });
  try {
    await settle();
    assert.ok(!written.includes('\x1b[?1003h'));
    // The only bubble ends just above the text box.
    input.emit('data', '\x1b[<2;52;25M');
    await settle();
    assert.ok(written.includes('\x1b[?1003h'));
    input.emit('data', '\x1b[A\r');
    await settle();
    const [, payload] = /\x1b\]52;c;([A-Za-z0-9+/=]+)\x07/.exec(written)!;
    assert.equal(
      Buffer.from(payload!, 'base64').toString(),
      'linha um\nlinha dois',
    );
    assert.ok(
      written.lastIndexOf('\x1b[?1000h') > written.lastIndexOf('\x1b[?1003l'),
    );
    input.emit('data', '\x1b[<2;52;25M');
    await settle();
    written = '';
    output.emit('resize');
    await settle();
    assert.ok(written.includes('\x1b[?1003l'));
  } finally {
    input.emit('data', '\x03');
    await running;
  }
});

const cecilia = '12025550105@s.whatsapp.net';

/** The whole program over the demo plus a journal, with its clock in hand. */
async function program(
  t: TestContext,
  {
    label = 'central-es',
    columns = 120,
    notifications,
    patch = () => ({}),
    fails = () => false,
  }: {
    label?: string;
    columns?: number;
    notifications?: boolean;
    patch?: (jid: string) => object;
    fails?: (command: TuiCommand) => boolean;
  } = {},
) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let written = '';
  let clock = demoNow;
  let sequence = 1000;
  const journal: {
    sequence: number;
    at: number;
    kind: string;
    data: object;
  }[] = [];
  const stored = new Map<string, Message[]>();
  const commands: TuiCommand[] = [];
  const [template] = (await demoCall({
    command: 'messages',
    jid: marina,
    limit: 1,
    offset: 0,
  }).then(({ data }) => data)) as Message[];
  const call: TuiCall = async (command) => {
    commands.push(command);
    if (fails(command)) throw new CommandError('TIMEOUT', 'x');
    if (command.command === 'events') {
      if (command.kind === 'messages.upsert')
        return liveResponse(
          journal
            .filter((row) => row.sequence > command.after)
            .filter(({ kind }) => kind === command.kind)
            .slice(0, 100),
        );
      if (!command.kind) return liveResponse([{ sequence }]);
    }
    if (command.command === 'chats') {
      const all = await withChats(patch)({
        ...command,
        limit: 1000,
        offset: 0,
      });
      // As in the runtime, a new message makes its chat the newest.
      const rows = (
        all.data as (Pick<ChatRow, 'jid' | 'joined'> & {
          activity: { timestamp: number };
        })[]
      ).map((chat) => ({
        ...chat,
        activity: {
          timestamp: Math.max(
            chat.activity.timestamp,
            ...jidsOf(chat).map((jid) => stored.get(jid)?.[0]?.timestamp ?? 0),
          ),
        },
      }));
      rows.sort((a, b) => b.activity.timestamp - a.activity.timestamp);
      return {
        ...all,
        data: rows.slice(command.offset, command.offset + command.limit),
      };
    }
    const response = await demoCall(command);
    return command.command === 'messages'
      ? {
          ...response,
          data: [
            ...jidsOf({
              jid: command.jid,
              joined: response.joined as ChatRow['joined'],
            }).flatMap((jid) => stored.get(jid) ?? []),
            ...(response.data as Message[]),
          ],
        }
      : response;
  };
  const input = Object.assign(new EventEmitter(), {
    isTTY: true,
    isRaw: false,
    setRawMode() {},
    setEncoding() {},
    resume() {},
    pause() {},
  });
  const output = Object.assign(new EventEmitter(), {
    isTTY: true,
    columns,
    rows: 30,
    destroyed: false,
    write(data: string, done?: () => void) {
      written += data;
      done?.();
      return true;
    },
  });
  const running = runTui({
    call,
    label,
    input: input as unknown as ReadStream,
    output: output as unknown as WriteStream,
    now: () => clock,
    ...(notifications === undefined ? {} : { notifications }),
  });
  await settle();
  const type = async (keys: string) => {
    input.emit('data', keys);
    await settle();
  };
  /** Passes this many seconds, one refresh at a time. */
  const pass = async (seconds: number) => {
    for (let second = 0; second < seconds; second++) {
      clock += 1000;
      t.mock.timers.tick(1000);
      // Everything here answers at once; drawing waits for the event loop.
      for (let turn = 0; turn < 5; turn++)
        await new Promise((resolve) => setImmediate(resolve));
    }
  };
  return {
    commands,
    type,
    pass,
    /** Moves only the clock, as when the machine sleeps. */
    sleep: (seconds: number) => (clock += seconds * 1000),
    arrive(jid: string, message: Partial<Message> = {}, kind = 'notify') {
      const id = `FICTIONAL-ARRIVED-${++sequence}`;
      const row = {
        ...template!,
        jid,
        id,
        timestamp: Math.floor(clock / 1000),
        fromMe: false,
        contentType: 'conversation' as const,
        quote: null,
        text: 'texto-secreto',
        ...message,
      };
      stored.set(jid, [row, ...(stored.get(jid) ?? [])]);
      const { fromMe } = row;
      journal.push({
        sequence,
        at: clock,
        kind: kind === 'history' ? 'history-chunk' : 'messages.upsert',
        data: { type: kind, keys: [{ remoteJid: jid, id, fromMe }] },
      });
    },
    written: () => written,
    /** Every notification so far, byte by byte. */
    notified: () =>
      written.match(/\x1b\](?:9|99|777);[^\x07\x1b]*(?:\x07|\x1b\\)/g) ?? [],
    titles: () => written.match(/\x1b\][02];[^\x07]*\x07/g) ?? [],
    async close(how: () => void = () => input.emit('data', '\x03')) {
      how();
      await running;
    },
    input,
  };
}
const told = (name: string) => `\x1b]777;notify;${name};Nova mensagem\x07`;

test('a message that arrives notifies once with the name, never the text', async (t) => {
  const app = await program(t);
  await app.pass(3);
  assert.deepEqual(app.notified(), []);
  app.arrive(cecilia);
  app.arrive(cecilia);
  await app.pass(5);
  assert.deepEqual(app.notified(), [told('Cecília')]);
  // The same burst goes on, then the person is quiet and writes again.
  for (let more = 0; more < 4; more++) {
    app.arrive(cecilia);
    await app.pass(12);
  }
  assert.equal(app.notified().length, 1);
  await app.pass(30);
  app.arrive(cecilia);
  await app.pass(5);
  assert.equal(app.notified().length, 2);
  // A number without a name, and media, whose content is not named either.
  await app.pass(10);
  app.arrive('5561990000101@s.whatsapp.net', {
    contentType: 'audioMessage',
    text: null,
  });
  await app.pass(5);
  assert.equal(app.notified()[2], told('+55 61 99000-0101'));
  assert.ok(app.notified().every((bytes) => !bytes.includes('secreto')));
  await app.close();
});

test('chats that arrive together share one summary, and notifications keep apart', async (t) => {
  const app = await program(t);
  app.arrive(cecilia);
  await app.pass(1);
  app.arrive(marina);
  // One person with two chats counts once.
  app.arrive(helenaLid);
  app.arrive(helenaPn);
  await app.pass(4);
  const summary =
    '\x1b]777;notify;WhatsApp;3 conversas com mensagens novas\x07';
  assert.deepEqual(app.notified(), [summary]);
  app.arrive('12025550103@s.whatsapp.net');
  await app.pass(5);
  assert.equal(app.notified().length, 1);
  await app.pass(6);
  assert.deepEqual(app.notified(), [summary, told('Lívia Prado')]);
  await app.close();
});

test('a renamed row goes on with its burst, and a split one notifies apart', async (t) => {
  pairing(t, 'before');
  const app = await program(t);
  app.arrive(helenaPn);
  await app.pass(5);
  assert.deepEqual(app.notified(), [told('Helena Couto')]);
  helena.pair = 'joined';
  await app.pass(12);
  app.arrive(helenaLid);
  await app.pass(5);
  assert.equal(app.notified().length, 1);
  // The burst was the LID's, so the number is someone else and is not quiet.
  helena.pair = 'conflict';
  await app.pass(12);
  app.arrive(helenaPn);
  await app.pass(5);
  assert.equal(app.notified().length, 2);
  await app.close();
});

test('only a new message a person wrote in a direct, listed chat notifies', async (t) => {
  const app = await program(t, {
    patch: (jid) => (jid === marina ? { archived: null } : {}),
  });
  const deleted = { status: 'deleted', source: 'revoke', observedAt: 1 };
  app.arrive(cecilia, {}, 'append');
  app.arrive(cecilia, {}, 'history');
  app.arrive(cecilia, { fromMe: true });
  app.arrive(cecilia, { contentType: 'reactionMessage', text: null });
  app.arrive(cecilia, { contentType: 'protocolMessage', text: null });
  app.arrive(cecilia, { editOf: { jid: cecilia, id: 'x', participant: null } });
  app.arrive(cecilia, { contentType: 'call', text: null });
  app.arrive(cecilia, { contentType: 'pinInChatMessage', text: null });
  app.arrive(cecilia, { stubType: 40, contentType: null, text: null });
  app.arrive(cecilia, { stubType: 2, contentType: null, text: null });
  app.arrive(cecilia, { deletion: deleted } as Partial<Message>);
  app.arrive(cecilia, { timestamp: demoNow / 1000 - 3600 });
  app.arrive(group);
  app.arrive('status@broadcast');
  // Still archived after the message, so not in the main list.
  app.arrive('5561990000102@s.whatsapp.net');
  await app.pass(5);
  assert.deepEqual(app.notified(), []);
  // The same path does notify, also where the archive state is unknown.
  app.arrive(marina);
  await app.pass(5);
  assert.deepEqual(app.notified(), [told('Marina Duarte')]);
  await app.close();
});

test('what arrived out of reach for long is not news, and a short failure loses nothing', async (t) => {
  let down = false;
  const app = await program(t, { fails: () => down });
  down = true;
  app.arrive(cecilia);
  await app.pass(20);
  down = false;
  await app.pass(5);
  assert.deepEqual(app.notified(), [told('Cecília')]);
  down = true;
  await app.pass(30);
  app.arrive(cecilia);
  await app.pass(40);
  down = false;
  await app.pass(5);
  app.arrive(marina);
  app.sleep(3600);
  await app.pass(5);
  assert.equal(app.notified().length, 1);
  await app.close();
});

test('the chat being read does not notify while the window has the keyboard', async (t) => {
  const app = await program(t);
  assert.ok(app.written().includes(reportFocus));
  await app.type('\x1b[I');
  app.arrive(marina);
  await app.pass(5);
  assert.deepEqual(app.notified(), []);
  // Another chat does, and so does the open one once the window is left.
  app.arrive(cecilia);
  await app.pass(12);
  await app.type('\x1b[O');
  app.arrive(marina);
  await app.pass(5);
  assert.deepEqual(app.notified(), [told('Cecília'), told('Marina Duarte')]);
  // Reading the chat ends its burst: a quick answer after leaving notifies.
  await app.type('\x1b[I');
  await app.pass(8);
  await app.type('\x1b[O');
  app.arrive(marina);
  await app.pass(5);
  assert.equal(app.notified().length, 3);
  await app.close();

  t.mock.timers.reset();
  // With one pane, a chat behind the list is not being read.
  const narrow = await program(t, { columns: 60 });
  await narrow.type('\x1b[I');
  narrow.arrive(marina);
  await narrow.pass(5);
  assert.equal(narrow.notified().length, 1);
  await narrow.type('\r');
  await narrow.pass(40);
  narrow.arrive(marina);
  await narrow.pass(5);
  assert.equal(narrow.notified().length, 1);
  await narrow.close();
});

test('a hostile name stays inside its field of the notification and the title', async (t) => {
  const names: [string, string][] = [
    ['Ana;Cobrança;x', 'Ana,Cobrança,x'],
    ['Ana\x07\x1b]0;tomado\x07', 'Ana'],
    ['Ana\x1b\\\x1b]777;notify;a;b\x1b\\', 'Ana'],
    ['Ana\x9c\x9d52;c;eA==\x9c', 'Ana'],
    ['4;50\nduas\u2028linhas\u202e', '4,50 duas linhas'],
    ['Ü\u0301'.repeat(3000), `${'Ü\u0301'.repeat(19)}Ü…`],
    ['\u200b\u2060', 'Contato'],
  ];
  for (const [name, shown] of names) {
    const app = await program(t, {
      label: name,
      patch: (jid) => (jid === cecilia ? { name, contact: null } : {}),
    });
    app.arrive(cecilia);
    await app.pass(5);
    const bytes = app.notified().join('');
    assert.match(bytes, /^\x1b\]777;notify;[^;]*;Nova mensagem\x07$/u);
    assert.doesNotMatch(bytes.slice(1, -1), /[\x00-\x1f\x7f-\x9f]/);
    if (!name.includes('\x9d') && !name.includes('\x1b'))
      assert.equal(bytes, told(shown));
    assert.doesNotMatch(app.titles()[0]!.slice(1, -1), /[\x00-\x1f\x7f-\x9f]/);
    assert.ok(Buffer.byteLength(app.titles()[0]!) < 256);
    await app.close();
    t.mock.timers.reset();
  }
});

test('the title has the account and the number of the unread filter, when known', async (t) => {
  let unread: (jid: string) => boolean = (jid) => jid !== group;
  const app = await program(t, {
    patch: (jid) => (unread(jid) ? {} : { lastMessage: null }),
  });
  const count = () => app.titles().at(-1);
  assert.equal(count(), '\x1b]2;(2) central-es · WhatsApp\x07');
  const written = app.titles().length;
  await app.pass(6);
  app.commands.length = 0;
  await app.pass(3);
  // An idle second still costs one read, and writes no title.
  assert.deepEqual(
    app.commands,
    Array(3).fill({ command: 'events', after: 0, tail: 1 }),
  );
  assert.equal(app.titles().length, written);
  unread = () => false;
  await app.pass(16);
  assert.equal(count(), '\x1b]2;central-es · WhatsApp\x07');
  await app.close();
});

test('without notifications nothing is asked, reported or notified', async (t) => {
  const app = await program(t, { notifications: false });
  app.arrive(cecilia);
  await app.pass(5);
  assert.deepEqual(app.notified(), []);
  assert.ok(!app.written().includes(reportFocus));
  assert.ok(
    !app.commands.some(
      (command) =>
        command.command === 'events' && command.kind === 'messages.upsert',
    ),
  );
  assert.ok(app.titles().length);
  await app.close();
});

test('every way out restores the title and stops focus reports', async (t) => {
  assert.ok(leaveTerminal.includes('\x1b[?1004l'));
  assert.ok(leaveTerminal.includes('\x1b]2;\x07\x1b[23;2t'));
  const ways: ((input: EventEmitter) => void)[] = [
    (input) => input.emit('data', 'q'),
    (input) => input.emit('end'),
    (input) => input.emit('error', new Error('x')),
    ...(['SIGINT', 'SIGTERM', 'SIGHUP'] as const).map(
      (signal) => () => void process.emit(signal),
    ),
  ];
  for (const way of ways) {
    const app = await program(t);
    assert.ok(app.written().startsWith('\x1b[22;2t'));
    app.arrive(cecilia);
    await app.pass(1);
    await app.close(() => way(app.input));
    assert.ok(app.written().endsWith(leaveTerminal));
    await app.pass(3);
    assert.ok(app.written().endsWith(leaveTerminal));
    t.mock.timers.reset();
  }
});

/** Message rows like the demo's, newest first, a minute apart. */
async function rowsLike(text: string, count: number): Promise<Message[]> {
  const { data } = await demoCall({
    command: 'messages',
    jid: marina,
    limit: 1,
    offset: 0,
  });
  const [row] = data as Message[];
  return Array.from({ length: count }, (_, index) => ({
    ...row!,
    id: `${text}-${index}`,
    text: `${text} ${index}`,
    timestamp: 1700000000 - index * 60,
  }));
}

test('searching shows chats and then messages, with one query after typing rests', async () => {
  const { model, commands, screen, press } = await open();
  const searches = () =>
    commands.flatMap((command) =>
      command.command === 'search' ? [command] : [],
    );
  assert.doesNotMatch(screen().canvas.plain().join('\n'), /Conversas/);
  press('/o');
  await searched();
  assert.match(screen().canvas.plain().join('\n'), /Digite ao menos 2 letras/);
  assert.deepEqual(searches(), []);
  for (const key of 'brigad ') press(key);
  await searched();
  assert.deepEqual(searches(), [
    { command: 'search', query: 'obrigad', limit: 50, offset: 0 },
  ]);
  const text = screen().canvas.plain().join('\n');
  assert.match(
    text,
    /Conversas[^]*Nenhuma conversa com esse nome[^]*Mensagens[^]*Marina Duarte +16:39[^]*Ótimo, muito obrigada![^]*Marina Duarte +15:44[^]*Obrigado pela foto![^]*99000-0102 +quarta-feira[^]*Obrigado pelo atendimento! +\S+ arquivada/,
  );
  // Results cost nothing while the journal stands still.
  await model.refresh();
  commands.length = 0;
  await model.refresh();
  assert.deepEqual(commands, [{ command: 'events', after: 0, tail: 1 }]);
  press('\x1b');
  assert.deepEqual(model.foundMessages, []);
  assert.doesNotMatch(screen().canvas.plain().join('\n'), /Mensagens/);

  // Status posts stay hidden, and so do chats without a person's message.
  press('/publica');
  await searched();
  assert.deepEqual(model.foundMessages, []);
  assert.match(
    screen().canvas.plain().join('\n'),
    /Nenhuma mensagem com esse texto/,
  );
});

test('a failed reading of the chats is repeated, and the search finds the one further back', async () => {
  let fails = true;
  const { model, press } = await open(async (command) => {
    // Only the reading for the search asks for the chats of every filter.
    const pool = command.command === 'chats' && command.archived === undefined;
    if (pool && fails) throw new CommandError('TIMEOUT', 'x');
    return demoCall(command);
  });
  const found = () => model.visibleChats.map(({ jid }) => jid);
  press('/99000-0102');
  await settle();
  assert.deepEqual(found(), []);
  fails = false;
  await model.refresh();
  await settle();
  assert.equal(found().length, 1);
});

test('the answer to an older search text is dropped', async () => {
  const late: (() => void)[] = [];
  const { model, press } = await open(async (command) => {
    const response = await demoCall(command);
    if (command.command === 'search' && command.query === 'quinta')
      await new Promise<void>((resolve) => late.push(resolve));
    return response;
  });
  press('/quinta');
  await searched();
  assert.equal(late.length, 1);
  press('\x7f\x7f\x7f\x7fero');
  await searched();
  const texts = () => model.foundMessages.map(({ message }) => message.text);
  assert.deepEqual(texts(), ['Quero sim. De manhã seria melhor, saio às 13h']);
  late[0]!();
  await settle();
  assert.equal(texts().length, 1);
  // Also when nothing is searched anymore.
  press('\x1b');
  press('/quinta');
  await searched();
  press('\x1b');
  late[1]!();
  await settle();
  assert.deepEqual(texts(), []);
  assert.equal(model.searching, 'short');
});

test('a chosen message opens its chat at that message, reading back to it, and marks nothing', async () => {
  const { model, commands, screen, press, changes } = await open();
  press('/molde da');
  await searched();
  // The arrow only chooses: the open chat and its menu stay as they are.
  press('\x1b[B');
  assert.equal(model.current?.jid, marina);
  assert.ok(model.pickedElsewhere);
  const tereza = '12025550108@s.whatsapp.net';
  // Only an opened result counts as read here, which silences its notifications.
  assert.ok(model.reading(marina) && !model.reading(tereza));
  model.focus = 'list';
  press('m');
  assert.equal(model.menu, null);
  press('\r');
  await settle();
  const visible = () => {
    const view = screen();
    return view.hits.find(({ menu }) =>
      menu?.message?.text?.startsWith('Guarde o molde'),
    );
  };
  assert.ok(visible());
  assert.ok(model.reading(tereza) && !model.reading(marina));
  assert.equal(model.focus, 'composer');
  assert.ok(model.scroll > 0 && model.marked);
  assert.equal(model.notice, null);
  assert.deepEqual(changes(), []);
  assert.ok(!commands.some(({ command }) => command === 'send'));

  // A click works too, also with one pane and in the chat already open.
  model.act({ do: 'bottom' });
  assert.equal(visible(), undefined);
  model.focus = 'search';
  const narrow = screen(70, 30);
  const hit = narrow.hits.find(({ action }) => action?.do === 'open-found')!;
  mouse(model, narrow, { type: 'mouse', action: 'press', x: hit.x, y: hit.y });
  await settle();
  assert.match(screen(70, 30).canvas.plain().join('\n'), /Guarde o molde/);
});

test('a found message that cannot be reached says so, after a bounded read', async () => {
  const [found] = await rowsLike('perdida', 1);
  const cases: [TuiCall, RegExp, number][] = [
    // Endless newer history.
    [
      async (command) =>
        command.command === 'messages'
          ? publicResponse(
              (await rowsLike('outra', command.limit)).map((row, index) => ({
                ...row,
                id: `outra-${command.offset + index}`,
                timestamp: 1800000000 - command.offset - index,
              })),
            )
          : demoCall(command),
      /antiga demais/,
      seekPages,
    ],
    // The chat goes past its date without it.
    [
      async (command) =>
        command.command === 'messages'
          ? publicResponse(
              (await rowsLike('outra', command.limit)).map((row) => ({
                ...row,
                timestamp: 1600000000,
              })),
            )
          : demoCall(command),
      /não aparece mais/,
      0,
    ],
    [
      async (command) => {
        if (command.command === 'messages' && command.limit === 100)
          throw new CommandError('TIMEOUT', 'x');
        return command.command === 'messages'
          ? publicResponse(
              (await rowsLike('outra', command.limit)).map((row) => ({
                ...row,
                timestamp: 1800000000,
              })),
            )
          : demoCall(command);
      },
      /não respondeu/,
      1,
    ],
    // Listed, but as an event without a bubble.
    [
      async (command) =>
        command.command === 'messages'
          ? publicResponse([
              { ...found!, jid: group, contentType: 'protocolMessage' },
            ])
          : demoCall(command),
      /não pode ser mostrada/,
      0,
    ],
  ];
  for (const [call, expected, pages] of cases) {
    const { model, commands, screen, press } = await open((command) =>
      command.command === 'search'
        ? Promise.resolve(publicResponse([{ ...found!, jid: group }]))
        : call(command),
    );
    press('/perdida');
    await searched();
    press('\r');
    // The screen reads older pages by itself only near the top: do not draw yet.
    await settle();
    await settle();
    assert.equal(
      commands.filter(
        (command) => command.command === 'messages' && command.limit === 100,
      ).length,
      pages,
    );
    screen();
    assert.equal(model.current?.jid, group);
    assert.equal(model.sought, null);
    assert.match(model.notice ?? '', expected);
    assert.match(screen(70, 30).canvas.plain().join('\n'), expected);
  }
});

test('more message results load near the end, and a failed page is said and retried by scrolling', async () => {
  const all = await rowsLike('resultado', 120);
  let failing = false;
  const { model, commands, screen, press } = await open(async (command) => {
    if (command.command !== 'search') return demoCall(command);
    if (failing) throw new CommandError('TIMEOUT', 'x');
    return publicResponse(
      all.slice(command.offset, command.offset + command.limit),
    );
  });
  const offsets = () =>
    commands.flatMap((command) =>
      command.command === 'search' ? [command.offset] : [],
    );
  const scroll = async (times: number) => {
    for (let index = 0; index < times; index++) {
      model.wheel('list', 1);
      screen();
    }
    await settle();
  };
  press('/resultado');
  await searched();
  screen();
  await settle();
  assert.deepEqual(offsets(), [0]);
  failing = true;
  await scroll(60);
  screen();
  await settle();
  // Scrolling asks again at its own pace, drawing alone does not.
  const failed = offsets().length;
  for (let index = 0; index < 5; index++) screen();
  await settle();
  assert.equal(offsets().length, failed);
  assert.match(screen().canvas.plain().join('\n'), /A busca falhou/);
  failing = false;
  await scroll(1);
  await scroll(60);
  await scroll(60);
  assert.equal(model.foundMessages.length, 120);
  assert.equal(model.searching, 'done');
  assert.match(screen().canvas.plain().join('\n'), /resultado 119/);
});

test('the matched text is found as the runtime compares it, and stays in a safe line', async () => {
  const part = (text: string, query: string) => excerpt(text, query)?.match;
  assert.equal(part('Vai de MANHÃ cedo', 'manhã'), 'MANHÃ');
  assert.equal(part('cafe\u0301 pronto', 'café'), 'cafe\u0301');
  assert.equal(part('a ﬁcha dela', 'ficha'), 'ﬁcha');
  // Accents count here, unlike in the search by name.
  assert.equal(part('Vai de manhã', 'manha'), undefined);

  const hostile = `${'contexto '.repeat(40)}\x1b]0;tomado\x07\x1b[2J\u202eAL\nVO 👩‍👩‍👧 ${'depois '.repeat(40)}`;
  const [row] = await rowsLike('x', 1);
  const { model, screen, press } = await open(async (command) =>
    command.command === 'search'
      ? publicResponse([{ ...row!, text: hostile.replace('\n', '') }])
      : demoCall(command),
  );
  press('/alvo');
  await searched();
  for (const [width, height] of [
    [44, 16],
    [70, 30],
    [150, 44],
  ] as const) {
    const plain = screen(width, height).canvas.plain();
    assert.doesNotMatch(plain.join(''), /[\x00-\x1f\u202e]/);
    for (const line of plain) assert.equal(textWidth(line), width);
    model.wheel('list', 1);
    assert.match(
      screen(width, 30).canvas.plain().join('\n'),
      /….*contexto ALVO 👩‍👩‍👧 .*…/,
    );
  }
});

const thanks = 'Ótimo, muito obrigada!';
/** Reactions asked for, in order. */
const reactions = (commands: TuiCommand[]) =>
  commands.flatMap((command) => (command.command === 'react' ? [command] : []));
/** The demo with another answer to `react`. */
const reacting =
  (answer: TuiCall): TuiCall =>
  (command) =>
    command.command === 'react' ? answer(command) : demoCall(command);
/** The demo with this account's reaction to the newest messages of a chat. */
const withReaction =
  (emoji: () => string | null, answer: TuiCall): TuiCall =>
  async (command) => {
    if (command.command === 'react') return answer(command);
    const response = await demoCall(command);
    if (command.command !== 'messages') return response;
    const own = emoji();
    return {
      ...response,
      data: (response.data as Message[]).map((row) => ({
        ...row,
        reactions: own
          ? [{ emoji: own, fromMe: true, sender: null, timestamp: 1 }]
          : [],
      })),
    };
  };
const answered = (acceptance: 'server-ack' | 'unknown') => async () =>
  liveResponse({ attempt: 'sdk-returned', acceptance });

test('a chosen emoji sends one reaction, marks the current one, and choosing it again removes it', async () => {
  const { model, commands, press, rightClick, screen, labels } = await open();
  const own = () =>
    model.messages
      .find(({ text }) => text === thanks)!
      .reactions.map(({ emoji }) => emoji);
  const { id } = model.messages.find(({ text }) => text === thanks)!;
  const before = screen().canvas.plain().slice(0, 40).join('\n');
  const list = () =>
    model.chats.map(({ jid, unread, archived, latestIncoming, timestamp }) => ({
      jid,
      unread,
      archived,
      latestIncoming,
      timestamp,
    }));
  const rows = list();
  assert.match(before, /Ótimo, muito obrigada!/);
  rightClick(marina, thanks);
  assert.deepEqual(labels(), [...quickEmoji, 'Responder', 'Copiar texto']);
  press('\x1b[C\x1b[C\r');
  await settle();
  assert.deepEqual(own(), ['❤️']);
  assert.match(screen().canvas.plain().join('\n'), / {2}❤️ {2}/);
  // Another emoji replaces it.
  rightClick(marina, thanks);
  assert.deepEqual(
    model.menu!.items.flatMap((item) =>
      item.icon === null && item.mine ? [item.label] : [],
    ),
    ['❤️'],
  );
  press('\x1b[D\r');
  await settle();
  assert.deepEqual(own(), ['🙏']);
  rightClick(marina, thanks);
  press('\x1b[D\r');
  await settle();
  assert.deepEqual(own(), []);

  const sent = reactions(commands);
  const target = { id, fromMe: false };
  assert.deepEqual(
    sent.map(({ key: _key, waitAckMs: _wait, ...command }) => command),
    [
      { command: 'react', jid: marina, target, emoji: '❤️' },
      { command: 'react', jid: marina, target, emoji: '🙏' },
      { command: 'react', jid: marina, target, remove: true },
    ],
  );
  assert.ok(sent.every(({ key }) => key.startsWith(ownKey)));
  assert.equal(new Set(sent.map(({ key }) => key)).size, 3);
  // Nothing else about the chats changed, nor what the list says of them.
  assert.deepEqual(list(), rows);
  model.act({ do: 'open', jid: cecilia });
  await settle();
  rightClick(cecilia, 'Te ligo mais tarde então, beijo');
  press('\x1b[C\r');
  await settle();
  const again = await open();
  assert.match(
    again.screen().canvas.plain().join('\n'),
    /Cecília +14:32 .*\n.* Te ligo mais tarde então, beijo/,
  );

  // In a group the author is named, except for own messages.
  model.act({ do: 'open', jid: group });
  await settle();
  for (const text of [
    'Centro com trânsito parado',
    'Rota de hoje: Jardim Aurora, Vila Nova e Centro.',
  ]) {
    rightClick(group, text);
    press('\x1b[C\r');
    await settle();
  }
  assert.deepEqual(
    reactions(commands)
      .slice(4)
      .map(({ target: { id: _id, ...rest } }) => rest),
    [
      { fromMe: false, participant: '12025550107@s.whatsapp.net' },
      { fromMe: true },
    ],
  );
});

test('a reaction is offered only where the runtime could accept it', async () => {
  const deleted = { status: 'deleted', source: 'revoke', observedAt: 1 };
  const cases: [string, Partial<Message>, boolean][] = [
    [marina, {}, true],
    [marina, { contentType: 'audioMessage', text: null }, true],
    [marina, { deletion: deleted } as Partial<Message>, false],
    [marina, { stubType: 2, contentType: null, text: null }, false],
    [marina, { stubType: 39, contentType: null, text: null }, false],
    [marina, { contentType: null, text: null }, false],
    [marina, { contentType: 'pinInChatMessage', text: null }, false],
    [marina, { editOf: { jid: marina, id: 'x', participant: null } }, false],
    [marina, { fromMe: true, status: 0 }, false],
    [marina, { fromMe: true, status: 1 }, false],
    [marina, { fromMe: true, status: 2 }, true],
    [helenaLid, { jid: helenaPn }, false],
    [helenaLid, {}, true],
    [helenaLid, { fromMe: true, status: 3 }, true],
    [marina, { jid: helenaLid }, false],
    [group, { participant: null }, false],
    // A group never reports the status of an own message.
    [group, { fromMe: true, status: 1 }, true],
    ['status@broadcast', {}, false],
  ];
  for (const [jid, patch, expected] of cases) {
    const { model, labels } = await open();
    model.act({ do: 'open', jid });
    await settle();
    const message = {
      ...model.messages[0]!,
      jid,
      fromMe: false,
      participant: jid === group ? '12025550107@s.whatsapp.net' : null,
      ...patch,
    };
    model.openMenu({ chat: model.current!, message }, { x: 0, y: 0 });
    assert.equal(
      labels()?.includes('👍') ?? false,
      expected,
      JSON.stringify([jid, patch]),
    );
  }
});

test('opening the menu, moving over the emoji or closing it sends no reaction', async () => {
  const { model, commands, press, screen, rightClick } = await open();
  const at = (action: 'press' | 'move' | 'menu', x: number, y: number) =>
    mouse(model, screen(), { type: 'mouse', action, x, y });
  const emoji = () =>
    screen().hits.filter(({ action }) => action?.do === 'choose')[0]!;
  rightClick(marina, thanks);
  press('\r');
  assert.ok(model.menu);
  const { x, y } = emoji();
  for (let column = 0; column < 24; column++) at('move', x + column, y);
  assert.equal(model.menu.selected, 5);
  // Text meant for the box below: its Enter must not choose what was passed over.
  press('ok\r');
  at('move', x, y);
  press('\x1b[200~ok\x1b[201~\r');
  assert.equal(model.menu.selected, -1);
  press('\x1b[C\x1b[D\x1b[B\x1b[A\x1b');
  assert.equal(model.menu, null);
  // Outside, the border, and the right button over an emoji.
  rightClick(marina, thanks);
  at('press', 1, 1);
  assert.equal(model.menu, null);
  rightClick(marina, thanks);
  at('press', x - 1, y);
  assert.ok(model.menu);
  at('menu', x, y);
  assert.equal(model.menu, null);
  // A click meant for a menu already gone does not act on the next one.
  rightClick(marina, thanks);
  const old = screen();
  model.closeMenu();
  rightClick(marina, 'Quero sim. De manhã seria melhor, saio às 13h');
  mouse(model, old, { type: 'mouse', action: 'press', x, y });
  await settle();
  assert.deepEqual(reactions(commands), []);
});

test('Up and Down pass the emoji as one row, Left and Right move in it', async () => {
  const { model, press, rightClick } = await open();
  rightClick(marina, thanks);
  const path = (keys: string[]) =>
    keys.map((key) => {
      press(`\x1b[${key}`);
      return model.menu!.selected;
    });
  assert.deepEqual(
    path(['B', 'C', 'C', 'B', 'C', 'B', 'B', 'D', 'A', 'A', 'A', 'C']),
    [0, 1, 2, 6, 6, 7, 0, 5, 7, 6, 0, 1],
  );
  model.closeMenu();
  // Only emoji: a message without text has nothing to copy or quote.
  const message = {
    ...model.messages.find(({ text }) => text === thanks)!,
    text: null,
  };
  model.openMenu({ chat: model.current!, message }, { x: 0, y: 0 });
  assert.deepEqual(path(['A', 'C', 'B', 'A']), [0, 1, 1, 1]);
});

test('a reaction shows as pending until the runtime reports it, and a second one is refused meanwhile', async () => {
  let own: string | null = null;
  let answer!: (response: Record<string, unknown>) => void;
  const { model, commands, press, rightClick, screen } = await open(
    withReaction(
      () => own,
      () => new Promise((resolve) => (answer = resolve)),
    ),
  );
  const text = () => screen().canvas.plain().join('\n');
  rightClick(marina, thanks);
  press('\x1b[C\r');
  await settle();
  assert.match(text(), /reagindo…/);
  assert.doesNotMatch(text(), /👍 {2}/);
  await model.refresh(true);
  assert.match(text(), /reagindo…/);

  rightClick(marina, thanks);
  press('\x1b[C\x1b[C\r');
  await settle();
  assert.equal(reactions(commands).length, 1);
  assert.match(model.notice ?? '', /ainda está a caminho/);
  // Closing asks once, as for an archive or read mark.
  assert.equal(model.input(parseKey('\x03'), 10), false);
  assert.match(model.notice ?? '', /Aguardando o WhatsApp/);
  assert.equal(model.input(parseKey('\x03'), 10), true);

  // The updated message can come before the answer, which still holds the next one.
  own = '👍';
  await model.refresh(true);
  assert.doesNotMatch(text(), /reagindo…/);
  assert.match(text(), / {2}👍 {2}/);
  answer(await answered('server-ack')());
  await settle();
  rightClick(marina, thanks);
  press('\x1b[C\r');
  await settle();
  assert.match(text(), /👍 .*removendo…/);
  own = null;
  answer(await answered('server-ack')());
  await settle();
  assert.doesNotMatch(text(), /removendo…/);
  assert.equal(reactions(commands).length, 2);
  assert.equal(model.input(parseKey('\x03'), 10), true);
});

test('refused and unconfirmed reactions say so in Portuguese and are never repeated', async () => {
  const refusal =
    (code: string, reason?: string, error = 'English text'): TuiCall =>
    async () => ({
      ok: false,
      code,
      error,
      ...(reason ? { details: { reason } } : {}),
    });
  const failed: TuiCall = async () => {
    throw new CommandError('TIMEOUT', 'x');
  };
  const unconfirmed = /^Sem confirmação ao reagir\. Confira no celular\.$/;
  const outcomes: [TuiCall, RegExp][] = [
    ...Object.entries({
      'target-not-reactable': /não aceita reação/,
      'incomplete-message-key': /falta o autor/,
      'cross-domain-route': /mudou de endereço/,
      'community-announcement-group': /avisos da comunidade/,
      'group-not-verified': /verificar este grupo/,
      'connection-not-open': /sem conexão/,
      'recipient-not-allowed': /não pode mexer/,
      'recipient-not-observed': /depois que a pessoa responder/,
      'a-later-reason': /recusou esta reação/,
    }).map(([reason, expected]): [TuiCall, RegExp] => [
      refusal('PRECONDITION_FAILED', reason),
      expected,
    ]),
    [refusal('PRECONDITION_FAILED'), /não tem mais esta mensagem/],
    [
      async () => ({
        ok: false,
        code: 'PRECONDITION_FAILED',
        error: 'English text',
        details: { storedIn: helenaLid },
      }),
      /guardada no outro endereço/,
    ],
    [
      refusal('INVALID_ARGUMENT', undefined, 'Unknown command'),
      /é antigo e ainda não sabe reagir/,
    ],
    [refusal('INVALID_ARGUMENT'), /recusou esta reação/],
    [refusal('NOT_RUNNING'), /não está rodando/],
    [failed, unconfirmed],
    [refusal('LOCAL_STATE'), unconfirmed],
    [refusal('UNKNOWN'), unconfirmed],
    [answered('unknown'), unconfirmed],
    [
      async () => liveResponse({ attempt: 'uncertain', acceptance: 'unknown' }),
      unconfirmed,
    ],
  ];
  await Promise.all(
    outcomes.map(async ([answer, expected]) => {
      const { model, commands, press, rightClick, screen } = await open(
        reacting(answer),
      );
      const before = model.messages;
      rightClick(marina, thanks);
      press('\x1b[C\r');
      await settle();
      await model.refresh(true);
      assert.equal(reactions(commands).length, 1);
      assert.match(model.notice ?? '', expected);
      assert.doesNotMatch(model.notice ?? '', /English/);
      assert.deepEqual(model.messages, before);
      assert.doesNotMatch(screen().canvas.plain().join('\n'), /reagindo…/);
    }),
  );
  const offline = await open(async (command) => ({
    ...(await demoCall(command)),
    connection: 'offline',
  }));
  offline.rightClick(marina, thanks);
  offline.press('\x1b[C\r');
  assert.deepEqual(reactions(offline.commands), []);
  assert.match(offline.model.notice ?? '', /sem conexão/);

  // The demo has a chat that refuses, too.
  const demo = await open();
  demo.model.act({ do: 'open', jid: announcements });
  await settle();
  demo.rightClick(
    announcements,
    'O elevador de serviço volta a funcionar amanhã às 8h',
  );
  demo.press('\x1b[C\r');
  await settle();
  assert.match(demo.model.notice ?? '', /avisos da comunidade/);
});

test('a reaction to an old message shows although refreshes read only the newest ones', async () => {
  const { model, commands, press } = await open();
  model.act({ do: 'open', jid: '12025550108@s.whatsapp.net' });
  await settle();
  await model.olderMessages();
  const message = model.messages[10]!;
  model.openMenu({ chat: model.current!, message }, { x: 0, y: 0 });
  press('\x1b[C\r');
  await settle();
  assert.equal(reactions(commands)[0]?.target.id, message.id);
  assert.equal(model.messages[10]?.id, message.id);
  assert.equal(model.messages[10].reactions[0]?.emoji, '👍');
});

test('the emoji row stays aligned and each emoji takes its own clicks at any edge', async () => {
  const { model, screen } = await open();
  const message = model.messages.find(({ text }) => text === thanks)!;
  for (const [width, height] of [
    [44, 16],
    [70, 30],
    [96, 30],
    [150, 44],
  ] as const)
    for (const x of [0, 43, width - 1])
      for (const y of [0, 13, height - 1]) {
        model.focus = 'composer';
        model.openMenu({ chat: model.current!, message }, { x, y });
        const view = screen(width, height);
        for (const row of view.canvas.plain())
          assert.equal(textWidth(row), width);
        const cells = view.hits
          .filter(({ action }) => action?.do === 'choose')
          .slice(0, 6);
        for (const [index, hit] of cells.entries()) {
          const at = hit.y * width + hit.x;
          assert.deepEqual(
            view.canvas.chars.slice(at, at + 4),
            [' ', quickEmoji[index], '', ' '],
            `${width} ${x},${y}`,
          );
          assert.deepEqual([hit.w, hit.x], [4, cells[0]!.x + index * 4]);
          mouse(model, view, {
            type: 'mouse',
            action: 'move',
            x: hit.x + 3,
            y: hit.y,
          });
          assert.equal(model.menu?.selected, index);
        }
      }
  // Where a terminal draws the heart in one cell, the other one is painted too.
  const canvas = new Canvas(6, 1, 0);
  canvas.text(1, 0, '❤️x');
  assert.ok(canvas.rows()[0]!.includes('  \x1b[2G❤️\x1b[4Gx'));
});

test('the agents panel names reactions and their removal', async () => {
  const operations = [
    { kind: 'react', jid: marina, emoji: '👍' },
    { kind: 'react', jid: marina, remove: true },
  ];
  const { model, screen } = await open(async (command) => {
    if (command.command === 'events' && command.kind)
      return liveResponse(
        command.after
          ? []
          : operations.map(({ kind, jid }, index) => ({
              sequence: index + 1,
              at: demoNow,
              data: { key: `agent-${index}`, kind, jid, messageId: null },
            })),
      );
    if (command.command === 'request')
      return liveResponse({
        key: command.key,
        operation: operations[Number(command.key.at(-1))],
        acceptance: 'server-ack',
      });
    return demoCall(command);
  });
  model.act({ do: 'agents' });
  await settle();
  const text = screen().canvas.plain().join('\n');
  assert.match(text, /Reagiu com 👍/);
  assert.match(text, /Removeu a reação/);
});

const question = 'Pode ser na cor *carvalho claro*, a mesma da porta?';

test('a joined person is one row with the whole history, read once and marked once', async () => {
  const { model, commands, changes, screen, rightClick, choose } = await open(
    (command) =>
      command.command === 'archive'
        ? Promise.resolve({ ...accepted(command), connection: 'open' })
        : demoCall(command),
  );
  const jids = model.chats.map(({ jid }) => jid);
  assert.ok(jids.includes(helenaLid) && !jids.includes(helenaPn));
  commands.length = 0;
  model.act({ do: 'open', jid: helenaLid });
  await settle();
  assert.deepEqual(
    [...new Set(model.messages.map(({ jid }) => jid))],
    [helenaPn, helenaLid],
  );
  const text = screen().canvas.plain().join('\n');
  assert.match(text, /orçamento da mesa segue válido/);
  assert.match(text, /carvalho claro, a mesma da porta/);
  assert.doesNotMatch(text, /outra conversa/);
  const read = commands.flatMap((command) =>
    command.command === 'messages' ? [command] : [],
  );
  assert.ok(read.every(({ jid }) => jid !== helenaPn));
  // The other reads are the list's previews.
  assert.equal(read.filter(({ limit }) => limit === 60).length, 1);
  rightClick(helenaLid);
  choose('Arquivar');
  await settle();
  assert.deepEqual(
    changes().map(({ key: _key, ...command }) => command),
    [
      {
        command: 'archive',
        jid: helenaLid,
        value: true,
        ifLatestIncoming: model.messages.at(-1)!.id,
      },
    ],
  );

  // A message found under the number opens the same conversation, at it.
  const { model: other, press } = await open();
  press('/sob medida');
  await searched();
  assert.equal(other.foundMessages[0]?.jid, helenaPn);
  other.act({ do: 'open-found', found: other.foundMessages[0]! });
  await settle();
  assert.equal(other.current?.jid, helenaLid);
  assert.ok(other.messages.some(({ jid }) => jid === helenaLid));
  assert.equal(other.notice, null);
  assert.ok(!other.pickedElsewhere && other.reading(helenaPn));
});

test('a row renamed from the number to the LID keeps the chat open, its draft and its recipient', async (t) => {
  pairing(t, 'before');
  const { model, commands, press, screen, rightClick, choose } = await open();
  const selected = () => model.chats[model.position(model.chats)]?.jid;
  model.act({ do: 'open', jid: helenaPn });
  await settle();
  press('já respondo');
  helena.pair = 'joined';
  await model.refresh(true);
  screen();
  assert.equal(selected(), helenaLid);
  assert.equal(model.draft, 'já respondo');
  assert.equal(model.notice, null);
  assert.ok(model.messages.some(({ jid }) => jid === helenaLid));
  assert.ok(model.reading(helenaLid) && model.reading(helenaPn));
  // The keyboard menu finds the row under its new name.
  model.focus = 'list';
  press('m');
  assert.equal(model.menu?.chat.jid, helenaLid);
  press('\x1b');
  // The text goes to the JID the chat was opened under, never to its new name.
  model.focus = 'composer';
  press('\r');
  await settle();
  const sent = () =>
    commands.flatMap((command) =>
      command.command === 'send' ? [command] : [],
    );
  assert.deepEqual(
    [sent()[0]?.jid, sent()[0]?.text],
    [helenaPn, 'já respondo'],
  );
  assert.deepEqual(model.outbox, []);
  // An answer and a reaction go to the JID that stores their message.
  rightClick(helenaPn, question);
  choose('Responder');
  press('pode\r');
  await settle();
  assert.equal(sent()[1]?.jid, helenaLid);
  rightClick(helenaPn, question);
  choose('👍');
  await settle();
  assert.deepEqual(
    commands.flatMap((command) =>
      command.command === 'react' ? [command.jid] : [],
    ),
    [helenaLid],
  );
  assert.equal(model.notice, null);
  // Under the number, neither is offered.
  rightClick(helenaPn, 'Vocês fazem mesa sob medida?');
  assert.deepEqual(
    model.menu?.items.map(({ label }) => label),
    ['Copiar texto'],
  );
  model.closeMenu();
  // A draft left before the rename is found under the new name.
  helena.pair = 'before';
  const left = await open();
  left.model.act({ do: 'open', jid: helenaPn });
  left.press('rascunho');
  left.model.act({ do: 'open', jid: marina });
  helena.pair = 'joined';
  await left.model.refresh(true);
  left.model.act({ do: 'open', jid: helenaLid });
  await settle();
  assert.equal(left.model.current?.jid, helenaLid);
  assert.equal(left.model.draft, 'rascunho');
});

test('a conflict splits the person in two, and no draft moves to the other one', async (t) => {
  pairing(t, 'before');
  const { model, commands, press, screen } = await open();
  model.act({ do: 'open', jid: helenaPn });
  await settle();
  press('só para o número');
  model.act({ do: 'open', jid: marina });
  helena.pair = 'joined';
  await model.refresh(true);
  model.act({ do: 'open', jid: helenaLid });
  await settle();
  assert.equal(model.draft, 'só para o número');

  helena.pair = 'conflict';
  await model.refresh(true);
  assert.equal(model.current?.jid, helenaLid);
  assert.equal(model.draft, '');
  assert.match(model.notice ?? '', /se separaram/);
  assert.ok(model.messages.every(({ jid }) => jid === helenaLid));
  const jids = model.chats.map(({ jid }) => jid);
  assert.ok(jids.includes(helenaLid) && jids.includes(helenaPn));
  assert.equal(model.chats[model.position(model.chats)]?.jid, helenaLid);
  assert.match(screen().canvas.plain()[1]!, /número em conflito/);
  assert.ok(!model.reading(helenaPn));
  press('para o LID');
  model.act({ do: 'open', jid: helenaPn });
  await settle();
  assert.equal(model.draft, 'só para o número');
  model.act({ do: 'open', jid: helenaLid });
  await settle();
  assert.equal(model.draft, 'para o LID');
  assert.ok(!commands.some(({ command }) => command === 'send'));

  // An answer belongs to the JID that stores its message, not to the open one.
  helena.pair = 'before';
  const answering = await open();
  answering.model.act({ do: 'open', jid: helenaPn });
  await settle();
  helena.pair = 'joined';
  await answering.model.refresh(true);
  answering.rightClick(helenaPn, question);
  answering.choose('Responder');
  answering.press('resposta para o LID');
  helena.pair = 'conflict';
  await answering.model.refresh(true);
  assert.deepEqual(
    [
      answering.model.current?.jid,
      answering.model.draft,
      answering.model.quote,
    ],
    [helenaPn, '', null],
  );
  assert.match(answering.model.notice ?? '', /se separaram/);
  answering.model.act({ do: 'open', jid: helenaLid });
  await settle();
  assert.equal(answering.model.draft, 'resposta para o LID');
  assert.equal(answering.model.quote?.jid, helenaLid);

  // Text for the number is never sent to the LID, however an answer to a
  // message of the LID was started, left, taken up again and cancelled.
  for (const [opened, away] of [
    [helenaLid, 'never'],
    [helenaLid, 'joined'],
    [helenaLid, 'conflict'],
    [helenaPn, 'never'],
    [helenaPn, 'joined'],
  ] as const) {
    helena.pair = 'before';
    const app = await open();
    const visit = async (jid: string) => {
      app.model.act({ do: 'open', jid });
      await settle();
    };
    await visit(helenaPn);
    app.press('só para o número');
    if (opened === helenaLid) await visit(marina);
    helena.pair = 'joined';
    await app.model.refresh(true);
    if (opened === helenaLid) await visit(helenaLid);
    app.rightClick(opened, question);
    app.choose('Responder');
    if (away === 'joined') {
      await visit(marina);
      await visit(helenaLid);
    }
    helena.pair = 'conflict';
    await app.model.refresh(true);
    assert.match(app.model.notice ?? '', /se separaram/);
    if (away === 'conflict') await visit(marina);
    await visit(helenaLid);
    app.press('\x1b');
    app.press('\r');
    await settle();
    assert.equal(app.model.draft, '', `${opened} ${away}`);
    assert.ok(!app.commands.some(({ command }) => command === 'send'));
    await visit(helenaPn);
    assert.equal(app.model.draft, 'só para o número');
    assert.equal(app.model.quote, null);
  }

  // Text for both, put away before the split, says so when it is taken up.
  helena.pair = 'before';
  const mixed = await open();
  mixed.model.act({ do: 'open', jid: helenaPn });
  await settle();
  helena.pair = 'joined';
  await mixed.model.refresh(true);
  mixed.rightClick(helenaPn, question);
  mixed.choose('Responder');
  mixed.press('para o LID \x1b');
  mixed.press('para o número');
  mixed.model.act({ do: 'open', jid: marina });
  helena.pair = 'conflict';
  await mixed.model.refresh(true);
  const check = /se separaram.*Confira o rascunho/;
  // Said at once, and again after passing over the chat before it loads.
  mixed.model.act({ do: 'open', jid: helenaLid });
  assert.match(mixed.model.notice ?? '', check);
  mixed.model.act({ do: 'open', jid: marina });
  mixed.model.act({ do: 'open', jid: helenaLid });
  await settle();
  assert.equal(mixed.model.draft, 'para o LID para o número');
  assert.match(mixed.model.notice ?? '', check);
  // Also when they separate with such text in the open chat, which keeps it.
  mixed.press('\x15');
  helena.pair = 'joined';
  await mixed.model.refresh(true);
  mixed.model.act({ do: 'bottom' });
  mixed.press('texto');
  mixed.model.notice = null;
  helena.pair = 'conflict';
  await mixed.model.refresh(true);
  assert.equal(mixed.model.draft, 'texto');
  assert.match(mixed.model.notice ?? '', check);

  // A refused answer does not join text written for the other JID.
  helena.pair = 'before';
  let refuse!: () => void;
  const refused = await open((command) =>
    command.command === 'send'
      ? new Promise((resolve) => {
          refuse = () =>
            resolve({ ok: false, code: 'PRECONDITION_FAILED', error: 'x' });
        })
      : demoCall(command),
  );
  refused.model.act({ do: 'open', jid: helenaPn });
  await settle();
  helena.pair = 'joined';
  await refused.model.refresh(true);
  refused.rightClick(helenaPn, question);
  refused.choose('Responder');
  refused.press('para o LID\r');
  refused.press('para o número');
  refuse();
  await settle();
  assert.equal(refused.model.draft, 'para o número');
  assert.match(refused.model.notice ?? '', /guardado como rascunho/);
  helena.pair = 'conflict';
  await refused.model.refresh(true);
  assert.equal(refused.model.draft, 'para o número');
  refused.model.act({ do: 'open', jid: helenaLid });
  await settle();
  assert.equal(refused.model.draft, 'para o LID');

  // Also for an open chat that the loaded list does not have. It opens under
  // the row's name, or under the JID named when text was already written.
  helena.pair = 'joined';
  const hidden = await open(withoutHelena);
  hidden.model.act({ do: 'open', jid: helenaPn });
  await settle();
  assert.equal(hidden.model.current?.jid, helenaLid);
  assert.notEqual(hidden.model.current.latestIncoming, undefined);
  hidden.model.act({ do: 'open', jid: marina });
  hidden.model.act({ do: 'open', jid: helenaPn });
  hidden.press('para quem abri');
  helena.pair = 'conflict';
  await hidden.model.refresh(true);
  assert.equal(hidden.model.current?.jid, helenaPn);
  assert.equal(hidden.model.draft, 'para quem abri');
  assert.ok(hidden.model.messages.every(({ jid }) => jid === helenaPn));
});

/** The demo with a list that does not have Helena, as when archived. */
const withoutHelena: TuiCall = async (command) => {
  const response = await demoCall(command);
  return command.command === 'chats'
    ? {
        ...response,
        data: (response.data as ChatRow[]).filter(
          ({ jid }) => jid !== helenaLid && jid !== helenaPn,
        ),
      }
    : response;
};

test('a runtime that joins nobody lists both chats and does not break', async () => {
  const { model, screen } = await open(async (command) => {
    const { joined: _joined, ...response } = await demoCall(command);
    if (command.command !== 'chats') return response;
    const rows = response.data as ChatRow[];
    return {
      ...response,
      data: rows.flatMap((row) => {
        const { joined, ...rest } = row;
        return joined ? [rest, { ...rest, jid: helenaPn }] : [rest];
      }),
    };
  });
  const jids = model.chats.map(({ jid }) => jid);
  assert.ok(jids.includes(helenaLid) && jids.includes(helenaPn));
  model.act({ do: 'open', jid: helenaPn });
  await settle();
  assert.equal(model.chats[model.position(model.chats)]?.jid, helenaPn);
  assert.match(screen().canvas.plain().join('\n'), /Helena Couto/);
});
