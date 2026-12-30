import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { configureObservability } from '../src/observability.js';
import { parseCommand } from '../src/protocol.js';
import { formatResponse } from '../src/response.js';
import { fakeDaemon, runCli, tempDir } from './helpers.js';
import { bob, fixture, group, lid, me, pn } from './fixtures/send-runtime.js';

const strangerPn = '12025550188@s.whatsapp.net';
const strangerLid = '900000000000288@lid';
const onlyLid = '900000000000289@lid';
const otherPn = '12025550189@s.whatsapp.net';
const otherLid = '900000000000290@lid';
const conflictLid = '900000000000291@lid';

type View = {
  description: string | null;
  participantCount: number;
  onlyThisAccount: boolean | null;
  members?: Record<string, unknown>[];
};
const participant = (id: string, phoneNumber?: string, admin?: string) => ({
  id,
  admin: admin ?? null,
  ...(phoneNumber && { phoneNumber }),
});
const compact = (data: unknown) =>
  (formatResponse('group', { ok: true, data } as never) as { data: View }).data;

test('a group tells its description, and who is in it only when asked', async () => {
  const f = fixture({
    seed: (store) => {
      store.observeMapping(pn, lid, 'lid-mapping.update');
      store.observeContact(
        { id: pn, name: 'Fictional Saved' },
        'contacts.upsert',
      );
      store.observeContact(
        { id: strangerPn, name: 'Fictional Number' },
        'contacts.upsert',
      );
      store.observeContact(
        { id: bob, notify: 'Fictional Bob' },
        'contacts.update',
      );
    },
    group: {
      subject: 'Fictional group',
      desc: 'Fictional rules',
      participants: [
        participant(me, undefined, 'superadmin'),
        participant(lid, undefined, 'admin'),
        participant(bob),
        participant(strangerLid, strangerPn),
        participant(onlyLid),
      ],
    },
  });
  const read = async (members?: true) =>
    (await f.runtime.execute({
      command: 'group',
      jid: group,
      ...(members && { members }),
    })) as View;
  try {
    assert.deepEqual(await read(), {
      jid: group,
      subject: 'Fictional group',
      description: 'Fictional rules',
      participantCount: 5,
      onlyThisAccount: false,
      communityAnnouncements: null,
    });
    const label = (field: string, value: string, jid?: string) => ({
      field,
      value,
      ...(jid && { jid }),
    });
    assert.deepEqual(compact(await read(true)).members, [
      {
        jid: '12025550199@s.whatsapp.net',
        admin: 'creator',
        self: true,
        contact: { phone: '+12025550199', mapping: 'unknown', labels: [] },
      },
      {
        jid: lid,
        admin: 'admin',
        contact: {
          phone: '+12025550101',
          mapping: 'known',
          labels: [label('name', 'Fictional Saved', pn)],
        },
      },
      // The name that a person chose is told apart from a saved one.
      {
        jid: bob,
        contact: {
          phone: null,
          mapping: 'unknown',
          labels: [label('notify', 'Fictional Bob')],
        },
      },
      // The number is what WhatsApp gave with the group, and proves no mapping.
      {
        jid: strangerLid,
        pn: strangerPn,
        contact: {
          phone: null,
          mapping: 'unknown',
          labels: [label('name', 'Fictional Number', strangerPn)],
        },
      },
      {
        jid: onlyLid,
        contact: { phone: null, mapping: 'unknown', labels: [] },
      },
    ]);
  } finally {
    await f.runtime.close();
  }
});

test('members leave no trace but a username that the SDK reports', async () => {
  const f = fixture({
    seed: (store) => configureObservability(store.directory, true),
    group: {
      subject: 'Fictional group',
      desc: 'Fictional secret rules',
      participants: [
        participant(strangerLid, strangerPn),
        { ...participant(onlyLid), username: 'fictional.user' },
      ],
    },
  });
  const members = { command: 'group', jid: group, members: true } as const;
  try {
    assert.equal(
      ((await f.runtime.execute(members)) as View).members!.length,
      2,
    );
    const events = await f.runtime.execute({
      command: 'events',
      after: 0,
      tail: 100,
    });
    assert.doesNotMatch(
      JSON.stringify(events),
      /9000000000002|12025550188|fictional\.user/,
    );
    const { contacts } = (await f.runtime.execute({
      command: 'contact',
      jid: onlyLid,
    })) as { contacts: { metadata: Record<string, { value: string }> }[] };
    assert.deepEqual(
      contacts.map(({ metadata }) =>
        Object.entries(metadata).map(([field, { value }]) => [field, value]),
      ),
      [[['username', 'fictional.user']]],
    );
  } finally {
    await f.runtime.close();
  }
  const files = readdirSync(f.directory, {
    recursive: true,
    withFileTypes: true,
  })
    .filter((file) => file.isFile())
    .map((file) => join(file.parentPath, file.name));
  assert.ok(files.some((file) => file.includes('/observability/')));
  for (const file of files) {
    const content = readFileSync(file, 'latin1');
    const parts = ['900000000000288', '12025550188', 'secret rules'];
    // The username is in the database, and nowhere else.
    if (file.includes('/observability/'))
      parts.push('900000000000289', 'fictional.user');
    for (const part of parts)
      assert.equal(content.includes(part), false, `${part} in ${file}`);
  }
});

test('the largest group fits the limit of one answer by far', async () => {
  const digits = (index: number) => String(index).padStart(6, '0');
  const f = fixture({
    seed: (store) => {
      for (let index = 0; index < 1024; index++)
        store.observeContact(
          {
            id: `12025${digits(index)}@s.whatsapp.net`,
            name: 'N'.repeat(100),
            notify: 'n'.repeat(100),
          },
          'contacts.upsert',
        );
    },
    group: {
      subject: 'S'.repeat(100),
      desc: 'd'.repeat(2048),
      participants: Array.from({ length: 1024 }, (_, index) =>
        participant(
          `900000${digits(index)}@lid`,
          `12025${digits(index)}@s.whatsapp.net`,
        ),
      ),
    },
  });
  try {
    const view = (await f.runtime.execute({
      command: 'group',
      jid: group,
      members: true,
    })) as View;
    assert.equal(view.members!.length, 1024);
    assert.equal(view.participantCount, 1024);
    assert.ok(JSON.stringify(view).length < 1024 * 1024);
  } finally {
    await f.runtime.close();
  }
});

test('a group without members or that cannot be read is told so, and members is asked with true', async () => {
  const empty = fixture({ group: { subject: 'Fictional', participants: [] } });
  const lost = fixture({ group: null });
  try {
    const view = (await empty.runtime.execute({
      command: 'group',
      jid: group,
    })) as View;
    assert.equal(view.description, null);
    assert.equal(view.onlyThisAccount, null);
    await assert.rejects(
      async () => lost.runtime.execute({ command: 'group', jid: group }),
      /PRIVATE_SDK_ERROR/,
    );
  } finally {
    await empty.runtime.close();
    await lost.runtime.close();
  }
  assert.throws(() =>
    parseCommand({ command: 'group', jid: group, members: false }),
  );
  assert.deepEqual(
    parseCommand({ command: 'group', jid: group, members: true }),
    { command: 'group', jid: group, members: true },
  );
});

test('--members reaches the runtime only when given', async (t) => {
  const directory = tempDir(t);
  const { requests } = await fakeDaemon(t, directory, () => ({
    ok: true,
    data: { jid: group, members: [] },
  }));
  await runCli(directory, ['group', '--jid', group]);
  await runCli(directory, ['group', '--jid', group, '--members']);
  assert.deepEqual(
    requests.map(({ members }) => members),
    [undefined, true],
  );
});

test('a number that contradicts what was proven is told as a conflict, and a missing address as null', async () => {
  const f = fixture({
    seed: (store) => {
      store.observeMapping(pn, lid, 'lid-mapping.update');
      store.observeMapping(pn, conflictLid, 'lid-mapping.update');
      store.observeMapping(otherPn, otherLid, 'lid-mapping.update');
      for (const [id, name] of [
        [strangerPn, 'Fictional Other'],
        [otherPn, 'Fictional Bob'],
        [onlyLid, 'Fictional Newcomer'],
        [pn, 'Fictional Saved'],
      ] as const)
        store.observeContact({ id, name }, 'contacts.upsert');
    },
    group: {
      participants: [
        participant(otherLid, strangerPn),
        participant(onlyLid, otherPn),
        participant(lid, pn),
        participant(''),
      ],
    },
  });
  const read = async () => {
    const view = (await f.runtime.execute({
      command: 'group',
      jid: group,
      members: true,
    })) as View;
    return compact(view).members;
  };
  const conflict = (jid: string, pn: string, labels: object[] = []) => ({
    jid,
    pn,
    contact: { phone: null, mapping: 'conflict', labels },
  });
  try {
    const expected = [
      // Proven to be another number.
      conflict(otherLid, strangerPn),
      // A number proven to be of another LID.
      conflict(onlyLid, otherPn, [
        { field: 'name', value: 'Fictional Newcomer' },
      ]),
      // In conflict before the group was read.
      conflict(lid, pn),
      // WhatsApp did not say who it is.
      { jid: null, contact: null },
    ];
    assert.deepEqual(await read(), expected);
    assert.deepEqual(await read(), expected);
  } finally {
    await f.runtime.close();
  }
});

test('the account is itself under its number or its LID, with or without a device', async () => {
  for (const own of [
    '12025550199@s.whatsapp.net',
    '12025550199:3@s.whatsapp.net',
    '900000000000299@lid',
    '900000000000299:7@lid',
  ]) {
    const f = fixture({ group: { participants: [participant(own)] } });
    try {
      const view = (await f.runtime.execute({
        command: 'group',
        jid: group,
        members: true,
      })) as View;
      assert.equal(view.onlyThisAccount, true, own);
      assert.equal(view.members![0]!.self, true, own);
    } finally {
      await f.runtime.close();
    }
  }
});
