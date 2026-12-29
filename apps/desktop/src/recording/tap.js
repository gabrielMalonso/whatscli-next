/**
 * Runs beside the page, where the sound is, and hands it over 20 ms at a time: as much as one
 * packet of Opus holds. It gives out nothing, so nobody hears themselves.
 */
const size = 960;

class Tap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(size);
    this.filled = 0;
  }

  process([[sound]]) {
    for (const value of sound ?? []) {
      this.block[this.filled++] = value;
      if (this.filled < size) continue;
      this.port.postMessage(this.block, [this.block.buffer]);
      this.block = new Float32Array(size);
      this.filled = 0;
    }
    return true;
  }
}

registerProcessor('tap', Tap);
