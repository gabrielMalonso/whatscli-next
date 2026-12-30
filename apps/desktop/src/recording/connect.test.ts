import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectVoice, loadFilter } from './connect.ts';

/** Only what is connected to what. */
class Node extends EventTarget {
  readonly context = { state: 'running', currentTime: 0 };
  readonly to = new Set<Node>();
  readonly said: unknown[] = [];
  readonly port = {
    onmessage: null as ((event: { data: unknown }) => void) | null,
    postMessage: (text: unknown) => {
      this.said.push(text);
      // How late the sound is.
      if (text === 'go')
        queueMicrotask(() => this.port.onmessage!({ data: 0.5 }));
    },
  };
  connect(next: Node): Node {
    this.to.add(next);
    return next;
  }
  disconnect(next?: Node): void {
    if (next) this.to.delete(next);
    else this.to.clear();
  }
}

type Loading = Parameters<typeof connectVoice>[2];
const later = () => new Promise((done) => setTimeout(done, 20));

function setup() {
  const [hold, recorder, filter] = [new Node(), new Node(), new Node()];
  /** When the end was asked for, and the way to give it. */
  const ends: [time: number, give: () => void][] = [];
  const end = (time: number) =>
    new Promise<void>((give) => ends.push([time, give]));
  const connect = (loading: unknown) =>
    connectVoice(
      hold as unknown as AudioWorkletNode,
      recorder as unknown as AudioNode,
      loading as Loading,
      end,
    );
  return { hold, recorder, filter, connect, ends };
}

test('the voice is let go only once there is a filter, and the end waits for all of it', async () => {
  const { hold, recorder, filter, connect, ends } = setup();
  let ready = (_: unknown) => {};
  const connected = connect(new Promise((done) => (ready = done)));
  await later();
  assert.deepEqual([hold.to.size, hold.said], [0, []]);
  ready({ filter, held: 0.25 });
  const finish = await connected;
  assert.deepEqual([[...hold.to], [...filter.to]], [[filter], [recorder]]);
  assert.deepEqual(hold.said, ['go']);
  let done = false;
  const finished = finish().then(() => (done = true));
  await later();
  // As late as the sound is, and what the filter holds.
  assert.deepEqual([ends[0]![0], done], [0.75, false]);
  ends[0]![1]();
  await finished;
  assert.deepEqual([filter.to.size, filter.said], [0, ['destroy']]);
});

test('without a filter, all of the voice is recorded as it is', async () => {
  for (const loading of [null, Promise.resolve(null)]) {
    const { hold, recorder, connect, ends } = setup();
    const finish = await connect(loading);
    assert.deepEqual([[...hold.to], hold.said], [[recorder], ['go']]);
    const finished = finish();
    assert.equal(ends[0]![0], 0.5);
    ends[0]![1]();
    await finished;
  }
});

test('a filter that stops in the middle leaves the rest of the voice as it is', async () => {
  const { hold, recorder, filter, connect } = setup();
  await connect(Promise.resolve({ filter, held: 0.25 }));
  filter.dispatchEvent(new Event('processorerror'));
  assert.deepEqual([[...hold.to], filter.to.size], [[recorder], 0]);
});

test('a filter that fails, or never answers, does not hold the person', async (t) => {
  const context = {} as BaseAudioContext;
  type Load = NonNullable<Parameters<typeof loadFilter>[1]>;
  const refused = () => Promise.reject(new Error('refused'));
  assert.equal(await loadFilter(context, refused), null);
  t.mock.method(AbortSignal, 'timeout', () => {
    const patience = new AbortController();
    setImmediate(() => patience.abort());
    return patience.signal;
  });
  const never = (() => new Promise(() => {})) as Load;
  assert.equal(await loadFilter(context, never), null);
});
