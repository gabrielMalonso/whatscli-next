import { connectVoice } from './connect.ts';
import { rate } from './ogg.ts';
import tap from './tap.js?url';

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
/** Ends once there is sound. It fails with the name of a `DOMException`. */
export type Open = (
  /** Whether to take the noise out. */
  clean: boolean,
  hearing: Hearing,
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

/** Those that the system has. It tells no name before the person allowed one of them. */
export const microphones = async (): Promise<MediaDeviceInfo[]> =>
  (await navigator.mediaDevices.enumerateDevices()).filter(
    ({ kind, label }) => kind === 'audioinput' && label,
  );

const stop = (stream: MediaStream | null): void =>
  stream?.getTracks().forEach((track) => track.stop());

/** The chosen one, by its name, because its number is another each time the app opens. */
async function listen(): Promise<MediaStream> {
  const find = async () =>
    (await microphones()).find(({ label }) => label === chosen)?.deviceId;
  const ask = (deviceId?: string) =>
    navigator.mediaDevices.getUserMedia({
      audio: deviceId ? { deviceId: { exact: deviceId } } : true,
    });
  const known = chosen ? await find() : undefined;
  const stream = await ask(known);
  if (!chosen || known || stream.getAudioTracks()[0]?.label === chosen)
    return stream;
  // Now there are names. Without the chosen one, that of the system is better than none.
  const found = await find().catch(() => undefined);
  if (!found) return stream;
  stop(stream);
  return ask(found);
}

export const openMicrophone: Open = async (clean, hearing) => {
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
  const encoder = new AudioEncoder({
    output: (chunk) => {
      const packet = new Uint8Array(chunk.byteLength);
      chunk.copyTo(packet);
      hearing.packet(packet);
    },
    error: lost,
  });
  /** Always after `free`: what the microphone gave is still on its way here. */
  const finish: Close = async () => {
    try {
      await Promise.race([
        context.close().then(() => encoder.flush()),
        after(patience),
      ]);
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
    stream = await listen();
    await context.audioWorklet.addModule(tap);
    const capture = new AudioWorkletNode(context, 'tap', {
      channelCount: 1,
      channelCountMode: 'explicit',
    });
    const heard = new Promise<void>((resolve) => {
      let timestamp = 0;
      let power = 0;
      let blocks = 0;
      capture.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
        resolve();
        if (encoder.state !== 'configured') return;
        const sound = new AudioData({
          format: 'f32-planar',
          sampleRate: rate,
          numberOfFrames: data.length,
          numberOfChannels: 1,
          timestamp,
          data: new Float32Array(data),
        });
        encoder.encode(sound);
        sound.close();
        timestamp += (data.length / rate) * 1e6;
        for (const value of data) power += value * value;
        if (++blocks < blocksInLevel) return;
        hearing.level(levelOf(power / (blocks * data.length)));
        power = 0;
        blocks = 0;
      };
    });
    const source = context.createMediaStreamSource(stream);
    source.connect(capture);
    // Silent, but WebKit runs only what leads somewhere.
    capture.connect(context.destination);
    void context.resume();
    if (await Promise.race([heard, after(patience).then(() => true)]))
      throw failure('NotReadableError');
    stream.getAudioTracks()[0]!.onended = lost;
    context.onstatechange = () => {
      if (context.state !== 'running') lost();
    };
    // Only now: a filter gives silence for a microphone that gives nothing.
    const leaveVoice = await connectVoice(source, capture, clean);
    return async () => {
      const last = leaveVoice();
      free();
      await Promise.race([last, after(patience)]);
      await finish();
    };
  } catch (error) {
    free();
    void finish();
    throw error;
  }
};
