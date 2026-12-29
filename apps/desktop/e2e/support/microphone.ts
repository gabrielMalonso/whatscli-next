import type { Page } from './page.ts';

/** This screen has no microphone. In its place, a tone that goes up and down. */
export const giveMicrophone = (page: Page): Promise<void> =>
  page.run(() => {
    const given: MediaStreamTrack[] = [];
    Object.assign(window, { given });
    // WebKit can drop what is set on `navigator.mediaDevices` itself, and make it again.
    MediaDevices.prototype.getUserMedia = () => {
      const context = new AudioContext();
      const end = context.createMediaStreamDestination();
      const loud = new GainNode(context, { gain: 0.3 });
      const waves = new OscillatorNode(context, { frequency: 2 });
      waves.connect(loud.gain);
      waves.start();
      const tone = new OscillatorNode(context, { frequency: 330 });
      tone.connect(loud).connect(end);
      tone.start();
      given.push(...end.stream.getTracks());
      return Promise.resolve(end.stream);
    };
  });
