/** Runs beside the page, where the sound is. Neither gives anything to the speakers. */

/** As much as one packet of Opus holds: 20 ms. */
const size = 960;

/**
 * Hands the sound over to the page, block by block. Told when the last of it should be here, it
 * ends at the first silence from then on: it gives what it has of the next block, then nothing,
 * and no more. The filter may never be silent, so a tenth of a second later it ends all the same.
 *
 * Until it hears of the end there are only zeros, which are not of the recording. So a few blocks of
 * zeros wait here, and go only if something comes after them.
 */
class Tap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(size);
    this.filled = 0;
    this.zeros = 0;
    this.end = Infinity;
    this.over = false;
    this.port.onmessage = ({ data }) => {
      this.end = data;
    };
  }

  give() {
    if (this.zeros < 10 && !this.block.some(Boolean)) this.zeros++;
    else {
      for (; this.zeros; this.zeros--)
        this.port.postMessage(new Float32Array(size));
      this.port.postMessage(this.block, [this.block.buffer]);
      this.block = new Float32Array(size);
    }
    this.filled = 0;
  }

  process([[sound]]) {
    if (this.over) return true;
    const late = currentTime - this.end;
    if (late > 0.1 || (late >= 0 && !sound?.some(Boolean))) {
      this.over = true;
      if (this.filled) this.give();
      this.port.postMessage(null);
      return true;
    }
    for (const value of sound ?? []) {
      this.block[this.filled++] = value;
      if (this.filled === size) this.give();
    }
    return true;
  }
}

/**
 * Keeps what the microphone gives until there is somewhere to send it, and from then on gives it
 * in the same order, as late as it had to wait. It says when the sound begins and, once it is
 * let go, how many seconds late that is.
 *
 * WebKit hands over the microphone before the system listens, and gives exact zeros until then.
 * No microphone does that in a quiet room, only one that is muted: after three seconds of zeros
 * that is what it is, and they count.
 */
class Hold extends AudioWorkletProcessor {
  constructor() {
    super();
    this.waiting = [];
    this.zeros = 0;
    this.begun = false;
    this.free = false;
    this.port.onmessage = () => {
      this.free = true;
      const samples = this.waiting.reduce((sum, one) => sum + one.length, 0);
      this.port.postMessage(samples / sampleRate);
    };
  }

  process([[sound]], [[out]]) {
    if (sound && !this.begun) {
      this.zeros += sound.length;
      this.begun = sound.some(Boolean) || this.zeros > 3 * sampleRate;
      if (this.begun) this.port.postMessage('sound');
    }
    if (sound && this.begun) this.waiting.push(sound.slice());
    if (this.free && this.waiting.length) out.set(this.waiting.shift());
    return true;
  }
}

registerProcessor('tap', Tap);
registerProcessor('hold', Hold);
