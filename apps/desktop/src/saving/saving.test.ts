import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { Doings } from '../actions/doing.ts';
import type { ActionCommand, ContactSeen } from '../bridge.ts';
import { problemsOf, wordOf } from '../toasts/heard.ts';
import { Saving } from './saving.ts';

const account = '12025550100';
const jid = '12025550125@s.whatsapp.net';
const recorded = { appStateResponse: { status: 'version-matched' } };
const refused = (reason: string | null, code = 'PRECONDITION_FAILED') => ({
  code,
  reason,
  sent: 'no',
});
const bia = {
  saved: true,
  firstName: 'Bia',
  lastName: 'Rocha',
  onPhone: false,
} as const;

/** A runtime with this contact, and how it takes each change. */
function setup(
  seen: ContactSeen,
  { name, profile }: { name?: string; profile?: string } = {},
) {
  const asked: ActionCommand[] = [];
  const runtime = {
    seen,
    reads: 0,
    failsRead: null as unknown,
    /** Before an answer to a reading. */
    waits: Promise.resolve(),
    take: (): unknown => recorded,
    /** What WhatsApp says of a number, or an error. */
    resolved: null as unknown,
    questions: [] as string[],
    /** Who is saved under another address. */
    others: {} as Record<string, ContactSeen>,
  };
  const doing = new Doings(async (_account, command) => {
    asked.push(command);
    return runtime.take();
  }).of(account);
  const named: string[] = [];
  const saving = new Saving(
    async (_account, command) => {
      if (command.command === 'resolve') {
        runtime.questions.push(command.phone);
        if (runtime.resolved instanceof Error) throw runtime.resolved;
        return runtime.resolved;
      }
      assert.equal(command.command, 'saved-contact');
      const { jid: at } = command as { jid: string };
      if (at !== jid) return { jid: at, ...runtime.others[at] };
      runtime.reads++;
      await runtime.waits;
      if (runtime.failsRead) throw runtime.failsRead;
      return { jid, ...runtime.seen };
    },
    doing,
    {
      account,
      jid,
      name: name ?? null,
      profile: profile ?? null,
      onSaved: (jid) => named.push(jid),
    },
  );
  return {
    asked,
    runtime,
    saving,
    doing,
    view: saving.snapshot,
    named: () => named.length,
    namedAt: named,
  };
}
const written = (command: ActionCommand | undefined) => {
  assert.equal(command?.command, 'save-contact');
  const {
    key: _key,
    command: _command,
    ...rest
  } = command as Extract<ActionCommand, { command: 'save-contact' }>;
  return rest;
};

test('a new contact begins with the name of the profile, goes to the phone, and is saved once', async () => {
  const { saving, view, asked, doing, named } = setup(
    { saved: false },
    { profile: 'Violeta do Trampolim' },
  );
  assert.partialDeepStrictEqual(view(), {
    saved: false,
    firstName: 'Violeta',
    lastName: 'do Trampolim',
    onPhone: true,
  });
  await saving.read();
  saving.write({ lastName: ' Lima ' });
  const [first] = [saving.save(), saving.save()];
  assert.equal(view().state, 'saving');
  // What is written by then is of nobody.
  saving.write({ firstName: 'Outra' });
  await first;
  assert.equal(asked.length, 1);
  assert.deepEqual(written(asked[0]), {
    jid,
    firstName: 'Violeta',
    lastName: 'Lima',
    onPhone: true,
    was: { saved: false },
  });
  assert.equal(view().state, 'done');
  assert.equal(named(), 1);
  assert.equal(wordOf(doing), 'Contato salvo');
});

test('a change shows the contact as WhatsApp has it, and keeps what was written meanwhile', async () => {
  const { saving, view, asked } = setup(
    { ...bia, firstName: 'Bia Maria' },
    { name: 'Bia Maria Rocha' },
  );
  assert.partialDeepStrictEqual(view(), {
    saved: true,
    read: false,
    firstName: 'Bia',
    lastName: 'Maria Rocha',
    onPhone: null,
  });
  saving.write({ lastName: 'Lima' });
  await saving.read();
  assert.partialDeepStrictEqual(view(), {
    // Apart where it was on the screen, or a part of the name would be there twice.
    firstName: 'Bia',
    lastName: 'Lima',
    onPhone: false,
  });
  await saving.save();
  assert.partialDeepStrictEqual(written(asked[0]), {
    firstName: 'Bia',
    lastName: 'Lima',
    onPhone: false,
    was: { ...bia, firstName: 'Bia Maria' },
  });
});

test('without a change nothing is asked', async () => {
  const { saving, view, asked, doing } = setup(bia, { name: 'Bia Rocha' });
  await saving.read();
  await saving.save();
  assert.equal(view().state, 'done');
  assert.deepEqual(asked, []);
  assert.equal(wordOf(doing), null);
});

test('saved before the contact was read, it goes as it was on the screen', async () => {
  const { saving, view, asked, runtime } = setup(
    { ...bia, firstName: 'Bia Maria' },
    { name: 'Bia Maria Rocha' },
  );
  let answer = () => {};
  runtime.waits = new Promise<void>((resolve) => (answer = resolve));
  void saving.read();
  saving.write({ firstName: 'Beatriz' });
  const saved = saving.save();
  answer();
  await saved;
  assert.equal(runtime.reads, 1);
  assert.partialDeepStrictEqual(written(asked[0]), {
    firstName: 'Beatriz',
    lastName: 'Maria Rocha',
    // Nobody had seen the switch, so it stays.
    onPhone: false,
  });
  assert.equal(view().state, 'done');
});

test('a contact that is not as it was on the screen is shown again, and not written over', async () => {
  // Another device saved them, and the app did not know.
  const known = setup(bia, { profile: 'Violeta' });
  await known.saving.save();
  assert.deepEqual(known.asked, []);
  assert.partialDeepStrictEqual(known.view(), {
    ...bia,
    state: 'open',
    problem: 'O contato mudou em outro aparelho. Confira.',
  });

  // It changes after it was read: the runtime says so.
  const late = setup(bia, { name: 'Bia Rocha' });
  await late.saving.read();
  late.saving.write({ lastName: 'Lima' });
  late.runtime.take = () => {
    late.runtime.seen = { ...bia, lastName: 'Souza' };
    throw refused('contact-changed');
  };
  await late.saving.save();
  assert.partialDeepStrictEqual(late.view(), {
    lastName: 'Souza',
    state: 'open',
    problem: 'O contato mudou em outro aparelho. Confira.',
  });
  assert.equal(late.asked.length, 1);
});

test('a reading that ends late never lets a name that was not seen be written over', async () => {
  const problem = 'O contato mudou em outro aparelho. Confira.';
  // Written while the first reading was on its way.
  const slow = setup(bia, { profile: 'Violeta' });
  const reading = slow.saving.read();
  slow.saving.write({ firstName: 'Violeta Lima' });
  await reading;
  assert.partialDeepStrictEqual(slow.view(), { ...bia, problem });

  // Saved while there was no answer, and read once the connection is back.
  const late = setup(bia, { profile: 'Violeta' });
  late.runtime.failsRead = { code: 'PRECONDITION_FAILED' };
  await late.saving.save();
  assert.equal(late.view().problem, 'Sem conexão com o WhatsApp.');
  late.runtime.failsRead = null;
  await late.saving.read();
  assert.partialDeepStrictEqual(late.view(), { ...bia, problem });
  assert.deepEqual([...slow.asked, ...late.asked], []);
});

test('who closes the window before it is read hears nothing', async () => {
  const { saving, doing } = setup(bia, { profile: 'Violeta' });
  const reading = saving.read();
  saving.write({ lastName: 'Lima' });
  saving.show(false);
  await reading;
  assert.deepEqual(problemsOf(doing), []);
});

test('once the connection is back, nothing says that it is missing', async () => {
  const { saving, view, runtime } = setup(bia, { name: 'Bia Rocha' });
  await saving.read();
  saving.write({ lastName: 'Lima' });
  runtime.take = () => {
    throw refused('connection-not-open');
  };
  await saving.save();
  assert.equal(view().problem, 'Sem conexão com o WhatsApp.');
  await saving.read();
  assert.partialDeepStrictEqual(view(), { lastName: 'Lima', problem: null });
});

test('what failed says why in one line, and keeps what was written', async () => {
  const { saving, view, runtime, asked, named } = setup({ saved: false });
  const says = async (problem: string) => {
    await saving.save();
    assert.partialDeepStrictEqual(view(), {
      firstName: 'Bia',
      state: 'open',
      problem,
    });
  };
  for (const [error, problem] of [
    [{ code: 'PRECONDITION_FAILED' }, 'Sem conexão com o WhatsApp.'],
    [{ code: 'INVALID_ARGUMENT' }, 'Esta conta precisa ser atualizada.'],
    [
      { code: 'contacts-not-read', message: 'x' },
      'Não deu para ler os contatos do WhatsApp.',
    ],
    [
      { code: 'unknown-contact-fields', message: 'x' },
      'Este contato só muda pelo celular.',
    ],
    [{ code: 'TIMEOUT', message: 'Demorou.' }, 'Demorou.'],
  ] as const) {
    runtime.failsRead = error;
    saving.write({ firstName: 'Bia' });
    await says(problem);
  }
  assert.deepEqual(asked, []);
  runtime.failsRead = null;
  for (const [error, problem] of [
    [refused('connection-not-open'), 'Sem conexão com o WhatsApp.'],
    [refused(null, 'SEND_NOT_WRITTEN'), 'Sem conexão com o WhatsApp.'],
    [refused('contacts-busy'), 'O WhatsApp não aceitou. Nada mudou.'],
  ] as const) {
    runtime.take = () => {
      throw error;
    };
    await says(problem);
  }
  const keys = asked.map(({ key }) => key);
  assert.equal(new Set(keys).size, 3);
  assert.equal(named(), 0);
});

test('one that WhatsApp did not confirm is looked for before it is asked again', async () => {
  const { saving, view, runtime, asked, named } = setup({ saved: false });
  saving.write({ firstName: 'Bia' });
  runtime.take = () => {
    throw { code: 'TIMEOUT', sent: 'unknown' };
  };
  await saving.save();
  assert.partialDeepStrictEqual(view(), {
    state: 'unsure',
    problem: 'O WhatsApp não confirmou.',
  });
  await settle();
  assert.equal(asked.length, 1);
  // It had not arrived: it goes once more, and still nobody knows.
  runtime.take = () => ({ attempt: 'uncertain' });
  await saving.save();
  assert.equal(asked.length, 2);
  assert.equal(view().state, 'unsure');
  // It had: there is nothing left to ask.
  runtime.seen = { saved: true, firstName: 'Bia', lastName: '', onPhone: true };
  await saving.save();
  assert.equal(asked.length, 2);
  assert.equal(view().state, 'done');
  assert.equal(named(), 1);
});

test('what is written after a save that nobody confirmed goes over that one, and is not lost', async () => {
  for (const isLate of [false, true]) {
    const { saving, view, runtime, asked } = setup({ saved: false });
    saving.write({ firstName: 'Bia' });
    const arrived = {
      saved: true,
      firstName: 'Bia',
      lastName: '',
      onPhone: true,
    } as const;
    runtime.take = () => {
      if (!isLate) runtime.seen = arrived;
      throw { code: 'TIMEOUT', sent: 'unknown' };
    };
    await saving.save();
    saving.write({ lastName: 'Rocha' });
    if (isLate) {
      // It comes only after the contact was read again.
      runtime.take = () => {
        runtime.seen = arrived;
        throw refused('contact-changed');
      };
      await saving.save();
      assert.partialDeepStrictEqual(view(), {
        lastName: 'Rocha',
        state: 'unsure',
      });
    }
    runtime.take = () => recorded;
    await saving.save();
    assert.equal(view().state, 'done');
    assert.partialDeepStrictEqual(written(asked.at(-1)), {
      lastName: 'Rocha',
      was: arrived,
    });
  }
});

test('several saves that nobody confirmed are all of this window, and lose nothing', async () => {
  const { saving, view, runtime, asked } = setup(bia, { name: 'Bia Rocha' });
  const named = (lastName: string) => ({ ...bia, lastName });
  const lost = () => {
    throw { code: 'TIMEOUT', sent: 'unknown' };
  };
  await saving.read();
  runtime.take = lost;
  for (const lastName of ['Lima', 'Lima Alves']) {
    saving.write({ lastName });
    await saving.save();
  }
  // A refusal of the next one says nothing of those.
  runtime.take = () => {
    throw refused('contacts-busy');
  };
  await saving.save();
  assert.partialDeepStrictEqual(view(), {
    lastName: 'Lima Alves',
    state: 'unsure',
    problem: 'O WhatsApp não confirmou.',
  });
  // The first one arrives after the reading, and the connection ends before the next.
  runtime.take = () => {
    runtime.seen = named('Lima');
    runtime.failsRead = { code: 'PRECONDITION_FAILED' };
    throw refused('contact-changed');
  };
  await saving.save();
  assert.partialDeepStrictEqual(view(), {
    lastName: 'Lima Alves',
    state: 'unsure',
    problem: 'Sem conexão com o WhatsApp.',
  });
  runtime.failsRead = null;
  runtime.take = () => recorded;
  await saving.save();
  assert.equal(view().state, 'done');
  assert.partialDeepStrictEqual(written(asked.at(-1)), {
    lastName: 'Lima Alves',
    was: named('Lima'),
  });
});

test('to go back to the name of before is asked too, while another one can arrive', async () => {
  const { saving, view, runtime, asked } = setup(bia, { name: 'Bia Rocha' });
  await saving.read();
  saving.write({ lastName: 'Lima' });
  runtime.take = () => ({ attempt: 'uncertain' });
  await saving.save();
  saving.write({ lastName: 'Rocha' });
  runtime.take = () => recorded;
  await saving.save();
  assert.equal(view().state, 'done');
  assert.partialDeepStrictEqual(written(asked[1]), {
    lastName: 'Rocha',
    was: bia,
  });
});

test('it is not said to be saved while another name can still take its place', async () => {
  for (const [names, landed] of [
    // Nothing arrived, and the name is there because it always was.
    [['Lima', 'Rocha'], 'Rocha'],
    // The first one arrived, and the second one still can.
    [['Lima', 'Alves', 'Lima'], 'Lima'],
  ] as const) {
    const { saving, view, runtime, asked } = setup(bia, { name: 'Bia Rocha' });
    await saving.read();
    runtime.take = () => ({ attempt: 'uncertain' });
    for (const lastName of names) {
      saving.write({ lastName });
      await saving.save();
    }
    runtime.seen = { ...bia, lastName: landed };
    await saving.save();
    assert.equal(asked.length, names.length + 1);
    assert.equal(view().state, 'unsure');
    runtime.take = () => recorded;
    await saving.save();
    assert.equal(view().state, 'done');
  }
});

test('a contact that changed, and cannot be read again, keeps what was written', async () => {
  const { saving, view, runtime } = setup(bia, { name: 'Bia Rocha' });
  await saving.read();
  saving.write({ lastName: 'Lima' });
  runtime.take = () => {
    runtime.failsRead = { code: 'PRECONDITION_FAILED' };
    throw refused('contact-changed');
  };
  await saving.save();
  assert.partialDeepStrictEqual(view(), {
    lastName: 'Lima',
    state: 'open',
    problem: 'Sem conexão com o WhatsApp.',
  });
});

test('when the window is gone, what went wrong is said at the foot of the app', async () => {
  const { saving, runtime, doing } = setup({ saved: false });
  saving.write({ firstName: 'Bia' });
  runtime.take = () => {
    saving.show(false);
    throw refused('contacts-busy');
  };
  await saving.save();
  assert.deepEqual(problemsOf(doing), [
    'Contato não salvo: O WhatsApp não aceitou. Nada mudou.',
  ]);

  // Also when it goes during the reading before the save.
  const other = setup(bia, { profile: 'Violeta' });
  const saved = other.saving.save();
  other.saving.show(false);
  await saved;
  assert.deepEqual(other.asked, []);
  assert.deepEqual(problemsOf(other.doing), [
    'Contato não salvo: O contato mudou em outro aparelho. Confira.',
  ]);
});

/** A runtime that takes a number only once WhatsApp confirmed it. */
function stranger(resolved: unknown) {
  const all = setup({ saved: false }, { profile: 'Violeta' });
  const { runtime } = all;
  runtime.resolved = resolved;
  runtime.take = () => {
    if (!runtime.questions.length) throw refused('recipient-not-observed');
    return recorded;
  };
  return all;
}

test('a number that WhatsApp did not confirm yet is asked for once, as it is saved', async () => {
  const { saving, view, asked, runtime, namedAt } = stranger({
    status: 'confirmed',
    jid,
  });
  await saving.read();
  assert.deepEqual(runtime.questions, []);
  await saving.save();
  assert.deepEqual(runtime.questions, ['+12025550125']);
  assert.equal(view().state, 'done');
  assert.deepEqual(namedAt, [jid]);
  const [first, second, ...more] = asked;
  assert.deepEqual(more, []);
  assert.deepEqual(written(first), written(second));
  assert.notEqual(
    (first as { key: string }).key,
    (second as { key: string }).key,
  );
});

test('nobody is saved without a confirmed number, and what was written stays', async () => {
  const cases: [unknown, string][] = [
    [{ status: 'unknown', jid: null }, 'O WhatsApp não confirmou este número.'],
    [
      { status: 'unknown', reason: 'sdk-query-failed', jid: null },
      'Não deu para saber agora.',
    ],
    [new Error('strange'), 'O WhatsApp não confirmou este número.'],
    [
      Object.assign(new Error(), { code: 'PRECONDITION_FAILED' }),
      'Sem conexão com o WhatsApp.',
    ],
    [
      Object.assign(new Error(), { code: 'INVALID_ARGUMENT' }),
      'Esta conta precisa ser atualizada.',
    ],
  ];
  for (const [resolved, problem] of cases) {
    const { saving, view, asked, named } = stranger(resolved);
    await saving.read();
    saving.write({ lastName: 'Lima' });
    await saving.save();
    assert.partialDeepStrictEqual(view(), {
      state: 'open',
      problem,
      lastName: 'Lima',
    });
    assert.equal(asked.length, 1);
    assert.equal(named(), 0);
  }
});

test('the own account is not saved, however its number was written', async () => {
  const { saving, view, asked, named } = stranger({
    status: 'confirmed',
    jid: `${account}@s.whatsapp.net`,
  });
  await saving.read();
  await saving.save();
  assert.equal(view().problem, 'Este é o número desta conta.');
  assert.equal(asked.length, 1);
  assert.equal(named(), 0);
});

test('the number is saved as WhatsApp writes it, and never over who is there already', async () => {
  const other = '120255501250@s.whatsapp.net';
  const free = stranger({ status: 'confirmed', jid: other });
  free.runtime.others[other] = { saved: false };
  await free.saving.read();
  await free.saving.save();
  assert.equal(free.view().state, 'done');
  assert.equal(free.view().number, '+120255501250');
  assert.equal(written(free.asked[1]).jid, other);
  assert.deepEqual(free.namedAt, [other]);

  const taken = stranger({ status: 'confirmed', jid: other });
  taken.runtime.others[other] = bia;
  await taken.saving.read();
  await taken.saving.save();
  assert.equal(taken.asked.length, 1);
  assert.partialDeepStrictEqual(taken.view(), {
    ...bia,
    state: 'open',
    number: '+120255501250',
    problem: 'Este número já está nos contatos. Confira.',
  });
});
