import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectVoice } from './connect.ts';

/** Only what is connected to what. */
class Node extends EventTarget {
  readonly context = {};
  readonly to = new Set<Node>();
  readonly port = { said: [] as string[], postMessage: this.say.bind(this) };
  say(text: string): void {
    this.port.said.push(text);
  }
  connect(next: Node): Node {
    this.to.add(next);
    return next;
  }
  disconnect(next?: Node): void {
    if (next) this.to.delete(next);
    else this.to.clear();
  }
}
type Load = NonNullable<Parameters<typeof connectVoice>[3]>;

function setup(load?: (filter: Node) => unknown) {
  const [microphone, recorder, filter, meter] = [
    new Node(),
    new Node(),
    new Node(),
    new Node(),
  ];
  microphone.connect(meter);
  microphone.connect(recorder);
  let loads = 0;
  let empty = () => {};
  const module = {
    noiseFilter: async () => filter,
    drained: () => new Promise<void>((done) => (empty = done)),
  };
  const connect = (reduce: boolean) =>
    connectVoice(
      microphone as unknown as AudioNode,
      recorder as unknown as AudioNode,
      reduce,
      (async () => {
        loads++;
        return load ? load(filter) : module;
      }) as unknown as Load,
    );
  return {
    microphone,
    recorder,
    filter,
    meter,
    connect,
    loads: () => loads,
    empty: () => empty(),
  };
}

test('with the filter off, nothing of it is loaded', async () => {
  const { microphone, recorder, meter, connect, loads } = setup();
  const finish = await connect(false);
  assert.deepEqual([...microphone.to], [meter, recorder]);
  assert.equal(loads(), 0);
  await finish();
});

test('with the filter on, the end waits for what it still holds', async () => {
  const { microphone, recorder, filter, meter, connect, empty } = setup();
  const finish = await connect(true);
  assert.deepEqual([...microphone.to], [meter, filter]);
  assert.deepEqual([...filter.to], [recorder]);
  let done = false;
  const finished = finish().then(() => (done = true));
  await new Promise(setImmediate);
  assert.deepEqual([...microphone.to], [meter]);
  assert.deepEqual([...filter.to], [recorder]);
  assert.equal(done, false);
  empty();
  await finished;
  assert.equal(filter.to.size, 0);
  assert.deepEqual(filter.port.said, ['destroy']);
});

test('a filter that does not load leaves the voice as it is', async () => {
  const missing = setup(() => {
    throw new Error('refused');
  });
  await (
    await missing.connect(true)
  )();
  const refused = setup(() => ({
    noiseFilter: () => Promise.reject(new Error('refused')),
  }));
  await refused.connect(true);
  assert.deepEqual(
    [...refused.microphone.to],
    [refused.meter, refused.recorder],
  );
});

test('a filter that never answers does not hold the person', async (t) => {
  t.mock.method(AbortSignal, 'timeout', () => {
    const patience = new AbortController();
    setImmediate(() => patience.abort());
    return patience.signal;
  });
  const { microphone, recorder, meter, connect } = setup(
    () => new Promise(() => {}),
  );
  await connect(true);
  assert.deepEqual([...microphone.to], [meter, recorder]);
});

test('a filter that stops in the middle leaves the rest of the voice as it is', async () => {
  const { microphone, recorder, filter, meter, connect } = setup();
  const finish = await connect(true);
  filter.dispatchEvent(new Event('processorerror'));
  assert.deepEqual([...microphone.to], [meter, recorder]);
  assert.equal(filter.to.size, 0);
  await finish();
  assert.deepEqual([...microphone.to], [meter]);
});
