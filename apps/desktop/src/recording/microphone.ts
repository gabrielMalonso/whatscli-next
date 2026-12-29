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
export type Open = (hearing: Hearing) => Promise<Close>;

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

export const openMicrophone: Open = async (hearing) => {
  // On macOS there are no devices at all when the app does not say what it wants them for.
  if (!navigator.mediaDevices || typeof AudioEncoder === 'undefined')
    throw failure('NotSupportedError');
  // Before anything is waited for, while the click still counts.
  const context = new AudioContext({ sampleRate: rate });
  let stream: MediaStream | null = null;
  let open = true;
  const free = () => {
    open = false;
    for (const track of stream?.getTracks() ?? []) track.stop();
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
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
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
    // The one place where the sound can change on its way, such as to take the noise out.
    context.createMediaStreamSource(stream).connect(capture);
    // Silent, but WebKit runs only what leads somewhere.
    capture.connect(context.destination);
    void context.resume();
    if (await Promise.race([heard, after(patience).then(() => true)]))
      throw failure('NotReadableError');
    stream.getAudioTracks()[0]!.onended = lost;
    context.onstatechange = () => {
      if (context.state !== 'running') lost();
    };
    return () => {
      free();
      return finish();
    };
  } catch (error) {
    free();
    void finish();
    throw error;
  }
};
