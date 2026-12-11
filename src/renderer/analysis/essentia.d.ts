// essentia.js の ESM ビルド（型が付いていないので、使う分だけ宣言する）
declare module 'essentia.js/dist/essentia-wasm.es.js' {
  export const EssentiaWASM: unknown
}
declare module 'essentia.js/dist/essentia.js-core.es.js' {
  interface EssentiaVector {
    delete(): void
  }
  export default class Essentia {
    constructor(wasm: unknown)
    version: string
    arrayToVector(a: Float32Array): EssentiaVector
    vectorToArray(v: EssentiaVector): Float32Array
    RhythmExtractor2013(
      signal: EssentiaVector,
      maxTempo?: number,
      method?: string,
      minTempo?: number,
    ): { bpm: number; ticks: EssentiaVector; confidence: number }
    KeyExtractor(signal: EssentiaVector): { key: string; scale: string; strength: number }
    shutdown(): void
  }
}
