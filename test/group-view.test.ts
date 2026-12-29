import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseCommand } from '../src/protocol.js';
import { formatResponse } from '../src/response.js';
import { bob, fixture, group, lid, me, pn } from './fixtures/send-runtime.js';

process.umask(0o077);
const strangerPn = '12025550188@s.whatsapp.net';
const strangerLid = '900000000000288@lid';
const onlyLid = '900000000000289@lid';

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

test('members leave no trace in the database, the journal or the diagnostics', async () => {
  const f = fixture({
    group: {
      subject: 'Fictional group',
      desc: 'Fictional secret rules',
      participants: [
        participant(strangerLid, strangerPn),
        participant(onlyLid),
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
    assert.doesNotMatch(JSON.stringify(events), /9000000000002|12025550188/);
  } finally {
    await f.runtime.close();
  }
  const files = readdirSync(f.directory, {
    recursive: true,
    withFileTypes: true,
  })
    .filter((file) => file.isFile())
    .map((file) => join(file.parentPath, file.name));
  assert.ok(files.length > 0);
  for (const file of files) {
    const content = readFileSync(file, 'latin1');
    for (const part of [
      '900000000000288',
      '900000000000289',
      '12025550188',
      'secret rules',
    ])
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
});
