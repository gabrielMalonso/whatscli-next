import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ReadStream, WriteStream } from 'node:tty';
import test from 'node:test';
import { CommandError } from '../src/errors.js';
import { mouse, runTui, leaveTerminal } from '../src/tui.js';
import { parseInput } from '../src/tui-input.js';
import {
  Model,
  excerpt,
  formatPhone,
  ownKey,
  searchDelayMs,
  seekPages,
} from '../src/tui-model.js';
import type {
  ChatRow,
  Message,
  TuiCall,
  TuiCommand,
} from '../src/tui-model.js';
import { textWidth, wrapSpans } from '../src/tui-screen.js';
import { tunnelArguments } from '../src/tui-ssh.js';
import { render } from '../src/tui-view.js';
import {
  demoCall,
  demoNow,
  group,
  helenaLid,
  helenaPn,
  marina,
} from './fixtures/tui-demo.js';
import { publicResponse } from './fixtures/responses.js';

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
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
      if (event.type !== 'mouse') model.input(event, 10);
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

test('one person with a proven mapping is one row, and the header opens the other chat', async () => {
  const { model, screen } = await open(async (command) => {
    const response = await demoCall(command);
    if (command.command !== 'chats') return response;
    return publicResponse(
      (response.data as { jid: string }[]).map((chat) =>
        chat.jid === helenaPn ? { ...chat, unread: true } : chat,
      ),
    );
  });
  const shown = model.chats.map(({ jid }) => jid);
  assert.ok(shown.includes(helenaLid) && !shown.includes(helenaPn));
  model.act({ do: 'open', jid: helenaLid });
  model.draft = 'rascunho';
  await settle();
  const view = screen();
  assert.match(view.canvas.plain()[2]!, /outra conversa deste número ■/);
  const link = view.hits.find(
    ({ action }) => action?.do === 'open' && action.jid === helenaPn,
  );
  model.act(link!.action!);
  await settle();
  assert.equal(model.current?.jid, helenaPn);
  assert.equal(model.draft, '');
  assert.ok(model.messages.every(({ jid }) => jid === helenaPn));
  // The person's row stays selected.
  assert.equal(model.chats[model.position(model.chats)]?.jid, helenaLid);

  for (const mapping of ['unknown', 'conflict']) {
    const apart = await open(async (command) => {
      const response = await demoCall(command);
      if (command.command !== 'chats') return response;
      return publicResponse(
        (response.data as { contact: object | null }[]).map((chat) => ({
          ...chat,
          contact: chat.contact && { ...chat.contact, mapping },
        })),
      );
    });
    const jids = apart.model.chats.map(({ jid }) => jid);
    assert.ok(jids.includes(helenaLid) && jids.includes(helenaPn));
    apart.model.act({ do: 'open', jid: helenaLid });
    assert.equal(apart.model.otherChat, undefined);
  }
});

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
  assert.deepEqual(
    names('\x1b[<2;5;7M\x1b[<2;5;7m\x1b[<35;6;8M\x1b[<1;1;1M\x1b[<65;1;1M'),
    ['menu 4,6', 'move 5,7', 'down 0,0'],
  );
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
  // The list shows Helena's LID chat; the header is the phone one.
  model.act({ do: 'open', jid: helenaPn });
  await settle();
  rightClick(helenaPn);
  assert.equal(model.menu?.chat.jid, helenaPn);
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
});

test('a reply is offered only where the runtime can quote', async () => {
  const deleted = { status: 'deleted', source: 'revoke', observedAt: 1 };
  const cases: [string, Partial<Message>, boolean][] = [
    [marina, {}, true],
    [marina, { deletion: deleted } as Partial<Message>, false],
    [marina, { stubType: 2, contentType: null, text: null }, false],
    [marina, { contentType: 'audioMessage', text: null }, false],
    [marina, { editOf: { jid: marina, id: 'x', participant: null } }, false],
    // Phone chat of a proven pair: its sends continue in the LID chat.
    [helenaPn, {}, false],
    [helenaLid, {}, true],
    [helenaLid, { fromMe: true }, false],
    [group, { fromMe: false, participant: null }, false],
    [group, { fromMe: true, participant: '1@lid' }, false],
    [group, { fromMe: true, participant: '12025550199@s.whatsapp.net' }, true],
  ];
  for (const [jid, patch, expected] of cases) {
    const { model, labels } = await open();
    model.act({ do: 'open', jid });
    await settle();
    const message = {
      ...model.messages[0]!,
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
    // eslint-disable-next-line no-control-regex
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
  assert.equal(model.current?.jid, '12025550108@s.whatsapp.net');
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
          ? publicResponse([{ ...found!, contentType: 'protocolMessage' }])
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
    // eslint-disable-next-line no-control-regex
    assert.doesNotMatch(plain.join(''), /[\x00-\x1f\u202e]/);
    for (const line of plain) assert.equal(textWidth(line), width);
    model.wheel('list', 1);
    assert.match(
      screen(width, 30).canvas.plain().join('\n'),
      /….*contexto ALVO 👩‍👩‍👧 .*…/,
    );
  }
});
