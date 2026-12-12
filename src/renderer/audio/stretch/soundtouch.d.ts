// soundtouchjs には型が付いていないので、使う分だけ宣言する
declare module 'soundtouchjs' {
  export class FifoSampleBuffer {
    readonly frameCount: number
    putSamples(samples: Float32Array, position?: number, numFrames?: number): void
    receiveSamples(output: Float32Array, numFrames?: number): void
  }
  export class SoundTouch {
    tempo: number
    readonly inputBuffer: FifoSampleBuffer
    readonly outputBuffer: FifoSampleBuffer
    readonly stretch: { setParameters(sampleRate: number, sequenceMs: number, seekWindowMs: number, overlapMs: number): void }
    process(): void
  }
}
