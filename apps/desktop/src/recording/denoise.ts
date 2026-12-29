import { GtcrnWorkletNode } from '@sapphi-red/web-noise-suppressor';
import worklet from '@sapphi-red/web-noise-suppressor/gtcrnWorklet.js?url';
// As text in this chunk: the content policy lets the page fetch nothing.
import model from '@sapphi-red/web-noise-suppressor/gtcrn.wasm?url&inline';
import { rate } from './ogg.ts';

/** 1530 samples stay in the filter, 32 ms, and `tap` hands over only whole blocks of 960. */
const held = 2560 / rate;

const pause = () => new Promise((done) => setTimeout(done, 5));

const peak = (analyser: AnalyserNode): number => {
  const samples = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(samples);
  return samples.reduce((most, one) => Math.max(most, Math.abs(one)), 0);
};

/**
 * The noise filter, once it really works. The package never says that its WASM is ready, or that
 * it was refused: until then it gives silence, and would take the start of the voice. So a low
 * tone goes through first. `signal` ends the wait.
 */
export async function noiseFilter(
  context: BaseAudioContext,
  signal: AbortSignal,
): Promise<AudioWorkletNode> {
  if (context.sampleRate !== rate) throw new Error('The filter needs 48 kHz');
  await context.audioWorklet.addModule(worklet);
  signal.throwIfAborted();
  const wasmBinary = Uint8Array.from(
    atob(model.slice(model.indexOf(',') + 1)),
    (character) => character.charCodeAt(0),
  ).buffer;
  // The type asks for less than the class of the page gives.
  const filter = new GtcrnWorkletNode(context as AudioContext, {
    maxChannels: 1,
    wasmBinary,
  });
  // Two channels become one: the package would leave the second silent.
  filter.channelCount = 1;
  filter.channelCountMode = 'explicit';
  let failed = false;
  filter.addEventListener('processorerror', () => (failed = true));
  const tone = new OscillatorNode(context);
  const low = new GainNode(context, { gain: 0.05 });
  const heard = new AnalyserNode(context, { fftSize: 2048 });
  tone.connect(low).connect(filter).connect(heard);
  tone.start();
  const check = () => {
    signal.throwIfAborted();
    if (failed) throw new Error('The filter stopped');
  };
  try {
    while (!peak(heard)) {
      await pause();
      check();
    }
    // Without an input the package does nothing, not even give what it holds: silence is one.
    const silence = new ConstantSourceNode(context, { offset: 0 });
    silence.connect(filter);
    silence.start();
    tone.stop();
    await drained(context);
    check();
    return filter;
  } catch (error) {
    filter.destroy();
    throw error;
  } finally {
    low.disconnect();
    filter.disconnect(heard);
  }
}

/** Waits for the end of the voice, which is still inside the filter. */
export async function drained(context: BaseAudioContext): Promise<void> {
  const end = context.currentTime + held;
  // A context that stopped gives nothing more.
  while (context.state === 'running' && context.currentTime < end)
    await pause();
}
