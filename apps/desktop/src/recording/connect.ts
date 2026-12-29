/** A filter that is not ready by then stays out: the person is waiting to speak. */
const patience = 2000;

/**
 * Puts the noise filter between the microphone and what records it, when `clean` says so. What is
 * said after this counts. They are connected already, and stay so with a filter that does not
 * load, or that stops in the middle: the voice is recorded as it is.
 *
 * Gives what ends it, which resolves when the last of the voice has reached `recorder`.
 */
export async function connectVoice(
  microphone: AudioNode,
  recorder: AudioNode,
  clean: boolean,
  load = () => import('./denoise.ts'),
): Promise<() => Promise<void>> {
  const { context } = microphone;
  const filtered = clean ? await ready(context, load) : null;
  // Without the filter nothing is on its way.
  if (!filtered) return async () => {};
  const { filter, drained } = filtered;
  let first: AudioNode = filter;
  let ended = false;
  filter.addEventListener('processorerror', () => {
    if (ended) return;
    first = recorder;
    microphone.disconnect(filter);
    filter.disconnect();
    microphone.connect(recorder);
  });
  microphone.disconnect(recorder);
  microphone.connect(filter).connect(recorder);
  return async () => {
    ended = true;
    microphone.disconnect(first);
    if (first === filter) await drained(context);
    filter.disconnect();
    filter.port.postMessage('destroy');
  };
}

type Filtered = {
  filter: AudioWorkletNode;
  drained: (context: BaseAudioContext) => Promise<void>;
};

async function ready(
  context: BaseAudioContext,
  load: () => Promise<typeof import('./denoise.ts')>,
): Promise<Filtered | null> {
  const signal = AbortSignal.timeout(patience);
  const late = new Promise<null>((done) =>
    signal.addEventListener('abort', () => done(null)),
  );
  const loading = load().then(
    async ({ noiseFilter, drained }): Promise<Filtered> => ({
      filter: await noiseFilter(context, signal),
      drained,
    }),
  );
  return Promise.race([loading.catch(() => null), late]);
}
