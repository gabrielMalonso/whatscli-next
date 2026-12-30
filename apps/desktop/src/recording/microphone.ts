import { connectVoice, loadFilter } from './connect.ts';
import { rate } from './ogg.ts';
import tap from './tap.js?url';
import { Volume } from './volume.ts';

/** What is heard while the microphone is open. */
type Hearing = {
  /** 20 ms of sound, in Opus. */
  packet: (packet: Uint8Array) => void;
  /** How loud it was, from 0 to 1, ten times a second. */
  level: (level: number) => void;
  /** It stopped by itself, such as one that was unplugged. */
  lost: () => void;
};
/** Frees the microphone at once, and ends after the last packet. */
export type Close = () => Promise<void>;
/**
 * Ends once there is sound, of which `hearing` gets all. It fails with the name of a
 * `DOMException`.
 */
export type Open = (
  /** Whether to take the noise out. */
  clean: boolean,
  /** How much louder to make it, in dB. */
  volume: () => number,
  hearing: Hearing,
  /** Gives it up before there is sound, and frees the microphone at once. */
  signal: AbortSignal,
) => Promise<Close>;

const bitrate = 32_000;
/** How long an open microphone may give nothing, and the encoder take to end. */
const patience = 5000;
/** Of 20 ms, in each level. */
const blocksInLevel = 5;

const failure = (name: string) => new DOMException('', name);
const after = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** From the power of the sound: 0 is a quiet room, and 1 a voice close to the microphone. */
const levelOf = (power: number): number =>
  Math.min(1, Math.max(0, (10 * Math.log10(power + 1e-10) + 55) / 45));

/** The name of the one that the person chose, or empty for that of the system. */
let chosen = '';
export const chooseMicrophone = (name: string): void => {
  chosen = name;
};

/**
 * Whether the system takes out what the speakers play. On macOS that is Apple's voice processing,
 * which stopped the music and gave most of a second of silence in the cold recordings measured, so
 * it is only for who has speakers.
 */
let echo = false;
export const hearSpeakers = (on: boolean): void => {
  echo = on;
};

/** Those that the system has. It tells no name before the person allowed one of them. */
export const microphones = async (): Promise<MediaDeviceInfo[]> =>
  (await navigator.mediaDevices.enumerateDevices()).filter(
    ({ kind, label }) => kind === 'audioinput' && label,
  );

const stop = (stream: MediaStream | null): void =>
  stream?.getTracks().forEach((track) => track.stop());

/** The chosen one, by its name, because its number is another each time the app opens. */
async function listen(signal: AbortSignal): Promise<MediaStream> {
  const find = async () =>
    (await microphones()).find(({ label }) => label === chosen)?.deviceId;
  const ask = (deviceId?: string) =>
    navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: echo,
        ...(deviceId && { deviceId: { exact: deviceId } }),
      },
    });
  const known = chosen ? await find() : undefined;
  const stream = await ask(known);
  if (!chosen || known || stream.getAudioTracks()[0]?.label === chosen)
    return stream;
  // Now there are names. Without the chosen one, that of the system is better than none.
  const found = await find().catch(() => undefined);
  if (!found) return stream;
  stop(stream);
  signal.throwIfAborted();
  return ask(found);
}

export const openMicrophone: Open = async (clean, volume, hearing, signal) => {
  // On macOS there are no devices at all when the app does not say what it wants them for.
  if (!navigator.mediaDevices || typeof AudioEncoder === 'undefined')
    throw failure('NotSupportedError');
  // Before anything is waited for, while the click still counts.
  const context = new AudioContext({ sampleRate: rate });
  let stream: MediaStream | null = null;
  let open = true;
  const free = () => {
    open = false;
    stop(stream);
  };
  const lost = () => {
    if (open) hearing.lost();
  };
  const gone = new Promise<void>((resolve) =>
    signal.addEventListener('abort', () => {
      free();
      resolve();
    }),
  );
  const encoder = new AudioEncoder({
    output: (chunk) => {
      const packet = new Uint8Array(chunk.byteLength);
      chunk.copyTo(packet);
      hearing.packet(packet);
    },
    error: lost,
  });
  const louder = new Volume(volume);
  let timestamp = 0;
  let power = 0;
  let blocks = 0;
  /** Encodes a block, as loud as it goes, and says how loud that is. */
  const keep = (block: Float32Array | null) => {
    if (!block || encoder.state !== 'configured') return;
    const sound = new AudioData({
      format: 'f32-planar',
      sampleRate: rate,
      numberOfFrames: block.length,
      numberOfChannels: 1,
      timestamp,
      data: new Float32Array(block),
    });
    encoder.encode(sound);
    sound.close();
    timestamp += (block.length / rate) * 1e6;
    for (const value of block) power += value * value;
    if (++blocks < blocksInLevel) return;
    hearing.level(levelOf(power / (blocks * block.length)));
    power = 0;
    blocks = 0;
  };
  /** Always after `free`: what the microphone gave is still on its way here. */
  const finish: Close = async () => {
    try {
      await Promise.race([context.close(), after(patience)]);
      keep(louder.raise(null));
      await Promise.race([encoder.flush(), after(patience)]);
    } catch {
      // What was encoded until then stays.
    }
    if (encoder.state !== 'closed') encoder.close();
  };
  try {
    encoder.configure({
      codec: 'opus',
      sampleRate: rate,
      numberOfChannels: 1,
      bitrate,
    });
    void context.resume();
    // All that the voice goes through gets ready while the microphone opens.
    const ready = context.audioWorklet.addModule(tap);
    const filter = clean ? loadFilter(context) : null;
    // Without a microphone nobody waits for it.
    ready.catch(() => {});
    stream = await listen(signal);
    await ready;
    signal.throwIfAborted();
    const mono = { channelCount: 1, channelCountMode: 'explicit' } as const;
    const capture = new AudioWorkletNode(context, 'tap', mono);
    const hold = new AudioWorkletNode(context, 'hold', {
      ...mono,
      numberOfOutputs: 2,
      outputChannelCount: [1, 1],
    });
    // Silent, but WebKit runs only what leads somewhere.
    capture.connect(context.destination);
    hold.connect(context.destination, 1);
    let ended = () => {};
    capture.port.onmessage = ({ data }: MessageEvent<Float32Array | null>) => {
      keep(louder.raise(data));
      if (!data) ended();
    };
    /** The last blocks can come even after the context closed, so `tap` says when it gave them. */
    const end = (time: number) =>
      new Promise<void>((resolve) => {
        ended = resolve;
        if (context.state === 'running') capture.port.postMessage(time);
        else resolve();
      });
    const heard = new Promise<void>((resolve) => {
      hold.port.onmessage = () => resolve();
    });
    const source = context.createMediaStreamSource(stream);
    source.connect(hold);
    if (await Promise.race([heard, gone, after(patience).then(() => true)]))
      throw failure('NotReadableError');
    signal.throwIfAborted();
    stream.getAudioTracks()[0]!.onended = lost;
    context.onstatechange = () => {
      if (context.state === 'running') return;
      lost();
      // Nothing more comes from `tap`.
      ended();
    };
    const voice = connectVoice(hold, capture, filter, end);
    return async () => {
      source.disconnect();
      free();
      const last = voice.then((leave) => leave());
      await Promise.race([last, after(patience)]);
      await finish();
    };
  } catch (error) {
    free();
    void finish();
    throw error;
  }
};
