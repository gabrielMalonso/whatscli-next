/** A filter that is not ready by then stays out: the person is waiting to speak. */
const patience = 2000;

type Filtered = {
  filter: AudioWorkletNode;
  /** The seconds of sound that stay inside it. */
  held: number;
};

/** The noise filter, or nothing when it does not load. */
export async function loadFilter(
  context: BaseAudioContext,
  load = () => import('./denoise.ts'),
): Promise<Filtered | null> {
  const signal = AbortSignal.timeout(patience);
  const late = new Promise<null>((done) =>
    signal.addEventListener('abort', () => done(null)),
  );
  const loading = load().then(
    async ({ noiseFilter, held }): Promise<Filtered> => ({
      filter: await noiseFilter(context, signal),
      held,
    }),
  );
  return Promise.race([loading.catch(() => null), late]);
}

/** Waits until that much more was played. */
export async function played(
  context: BaseAudioContext,
  seconds: number,
): Promise<void> {
  const end = context.currentTime + seconds;
  // A context that stopped gives nothing more.
  while (context.state === 'running' && context.currentTime < end)
    await new Promise((done) => setTimeout(done, 5));
}

/**
 * Sends the voice that `hold` keeps to `recorder`, all of it, through the filter once that is
 * ready. With a filter that does not load, or that stops in the middle, the voice is recorded as
 * it is.
 *
 * Gives what ends it, after nothing more goes into `hold`. That resolves when the last of the
 * voice has reached `recorder`.
 */
export async function connectVoice(
  hold: AudioWorkletNode,
  recorder: AudioNode,
  loading: Promise<Filtered | null> | null,
  /** Ends once `recorder` had all that comes until then, in the time of the context. */
  end: (time: number) => Promise<void>,
): Promise<() => Promise<void>> {
  const filtered = await loading;
  const filter = filtered?.filter;
  let inside = filtered?.held ?? 0;
  if (filter) {
    filter.addEventListener('processorerror', () => {
      inside = 0;
      hold.disconnect(filter);
      filter.disconnect();
      hold.connect(recorder);
    });
    hold.connect(filter).connect(recorder);
  } else hold.connect(recorder);
  const late = await new Promise<number>((done) => {
    hold.port.onmessage = ({ data }) => {
      if (typeof data === 'number') done(data);
    };
    hold.port.postMessage('go');
  });
  return async () => {
    await end(hold.context.currentTime + late + inside);
    filter?.disconnect();
    filter?.port.postMessage('destroy');
  };
}
