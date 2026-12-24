// Runs beside the page and hands the microphone's sound over in small pieces. It keeps nothing.
// @ts-nocheck -- audio worklets have their own global names, which the type check of the page does not know.
/* global AudioWorkletProcessor, registerProcessor */
const SIZE = 1024;
registerProcessor(
  "twiggy-ears",
  class extends AudioWorkletProcessor {
    piece = new Float32Array(SIZE);
    filled = 0;
    process([input]) {
      const sound = input?.[0];
      if (!sound) return true;
      for (const sample of sound) {
        this.piece[this.filled++] = sample;
        if (this.filled < SIZE) continue;
        this.port.postMessage(this.piece);
        this.piece = new Float32Array(SIZE);
        this.filled = 0;
      }
      return true;
    }
  },
);
