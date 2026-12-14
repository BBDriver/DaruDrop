import { decaySpectrum, packSpectrum, SPECTRUM_BINS, updateSpectrum } from '@shared/spectrum'
import { BANDS, SILENT_FRAME, type AnalysisFrame } from '@shared/analysis'

/**
 * dB値の配列（AnalyserNode.getFloatFrequencyData）から、帯域内の平均パワーを dB で返す。
 * binHz = sampleRate / fftSize
 */
export function bandPowerDb(freqDb: Float32Array, binHz: number, lo: number, hi: number): number {
  const from = Math.max(1, Math.floor(lo / binHz))
  const to = Math.min(freqDb.length - 1, Math.ceil(hi / binHz))
  if (to < from) return -Infinity
  let sum = 0
  for (let i = from; i <= to; i++) {
    const db = freqDb[i]
    if (db > -200) sum += Math.pow(10, db / 10)
  }
  const mean = sum / (to - from + 1)
  return mean > 0 ? 10 * Math.log10(mean) : -Infinity
}

/** 時間波形の RMS を dB で返す */
export function rmsDb(samples: Float32Array): number {
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  const rms = Math.sqrt(sum / samples.length)
  return rms > 0 ? 20 * Math.log10(rms) : -Infinity
}

/**
 * dB 値を 0〜1 にする。曲ごとの音量差を吸収するため、最近の最大値（ゆっくり下がる）を上端、
 * そこから rangeDb 下を下端にとる。値の動きは「速く上がり、ゆっくり下がる」ようにならす。
 */
export class BandNormalizer {
  private peakDb: number
  private value = 0

  constructor(
    private readonly rangeDb = 30,
    /** 上端の下限（無音近くで小さな音を大きく見せすぎない） */
    private readonly minPeakDb = -50,
    /** 上端が1秒あたりに下がる量 */
    private readonly peakDecayDbPerSec = 1.5,
    /** 上がるときのならし（1に近いほど速い） */
    private readonly attack = 0.6,
    /** 下がるときのならし */
    private readonly release = 0.12,
  ) {
    this.peakDb = minPeakDb
  }

  update(db: number, dtSec: number): number {
    if (Number.isFinite(db) && db > this.peakDb) this.peakDb = db
    else this.peakDb = Math.max(this.minPeakDb, this.peakDb - this.peakDecayDbPerSec * dtSec)
    const floor = this.peakDb - this.rangeDb
    const target = Number.isFinite(db) ? clamp01((db - floor) / this.rangeDb) : 0
    // 60fps 前提の係数を、実際の経過時間に合わせて補正する
    const k = target > this.value ? this.attack : this.release
    const kk = 1 - Math.pow(1 - k, Math.max(0.25, dtSec * 60))
    this.value += (target - this.value) * kk
    return this.value
  }

  reset(): void {
    this.peakDb = this.minPeakDb
    this.value = 0
  }
}

/**
 * 盛り上がり（F-19 の energy）。全体の大きさ（dB）を、最近の一番大きい音（数分かけてゆっくり下がる）から
 * rangeDb 下までで 0〜1 にする（loudness）。energy はそれを数十秒単位でならした値。
 * BandNormalizer は数秒で上端が下がるので、曲の中の静かな区間でも大きく見えてしまう。ここでは上端をほぼ動かさない
 */
export class EnergyMeter {
  private refDb: number
  loudness = 0
  energy = 0

  constructor(
    private readonly rangeDb = 18,
    private readonly minRefDb = -40,
    /** 上端が1秒あたりに下がる量（ブレイクが2分続いても 3dB ほど） */
    private readonly refDecayDbPerSec = 0.025,
    /** energy のならしの時定数（秒） */
    private readonly tauSec = 12,
  ) {
    this.refDb = minRefDb
  }

  update(db: number, dtSec: number): void {
    if (Number.isFinite(db) && db > this.refDb) this.refDb = db
    else this.refDb = Math.max(this.minRefDb, this.refDb - this.refDecayDbPerSec * dtSec)
    this.loudness = Number.isFinite(db) ? clamp01((db - (this.refDb - this.rangeDb)) / this.rangeDb) : 0
    this.energy += (this.loudness - this.energy) * (1 - Math.exp(-dtSec / this.tauSec))
  }
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

/**
 * 再生中の音を解析する（F-04）。AnalyserNode を一定間隔で読み、低音・中音・高音・全体音量を出す。
 * 描画とは別のタイマーで回すので、操作画面が隠れていても値は更新され続ける。
 */
export class Analyzer {
  readonly node: AnalyserNode
  private readonly freq: Float32Array<ArrayBuffer>
  private readonly time: Float32Array<ArrayBuffer>
  private readonly norm = {
    bass: new BandNormalizer(30),
    mid: new BandNormalizer(30),
    high: new BandNormalizer(30),
    level: new BandNormalizer(36),
  }
  private frame: AnalysisFrame = { ...SILENT_FRAME }
  private timer: number | null = null
  private lastT = 0
  private readonly energyMeter = new EnergyMeter()
  /** ブロックごとの RMS を少しならしたもの（1フレームの瞬間値だとキックの間で大きく揺れる） */
  private slowDb = -Infinity
  private listeners = new Set<(f: AnalysisFrame) => void>()
  /** スペクトラムのならした値と、渡すバイト列（V-1） */
  private readonly specState = new Float32Array(SPECTRUM_BINS)
  private readonly specBytes = new Uint8Array(SPECTRUM_BINS * 2)

  constructor(
    private readonly ctx: AudioContext,
    source: AudioNode,
  ) {
    this.node = ctx.createAnalyser()
    this.node.fftSize = 2048
    // ならしは BandNormalizer で行うので、Analyser 側ではしない
    this.node.smoothingTimeConstant = 0
    source.connect(this.node)
    this.freq = new Float32Array(this.node.frequencyBinCount)
    this.time = new Float32Array(this.node.fftSize)
  }

  start(intervalMs = 1000 / 60): void {
    if (this.timer !== null) return
    this.lastT = performance.now()
    this.timer = window.setInterval(() => this.tick(), intervalMs)
  }

  stop(): void {
    if (this.timer !== null) window.clearInterval(this.timer)
    this.timer = null
  }

  /** 最新の値（毎フレーム読む用。React の state には入れない） */
  get latest(): AnalysisFrame {
    return this.frame
  }

  subscribe(fn: (f: AnalysisFrame) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private tick(): void {
    const now = performance.now()
    const dt = Math.min(0.25, (now - this.lastT) / 1000)
    this.lastT = now

    if (this.ctx.state !== 'running') {
      // 一時停止中は値を落としていく
      this.frame = {
        bass: this.norm.bass.update(-Infinity, dt),
        mid: this.norm.mid.update(-Infinity, dt),
        high: this.norm.high.update(-Infinity, dt),
        level: this.norm.level.update(-Infinity, dt),
        // 一時停止中は盛り上がりを動かさない（再開したときに急に落ちないように）
        energy: this.energyMeter.energy,
        loudness: 0,
        spectrum: this.specBytes,
      }
      decaySpectrum(this.specState, dt)
      packSpectrum(this.specState, null, this.specBytes)
    } else {
      this.node.getFloatFrequencyData(this.freq)
      this.node.getFloatTimeDomainData(this.time)
      if (!this.time.every(Number.isFinite)) {
        this.time.fill(0)
        this.freq.fill(-Infinity)
      }
      const binHz = this.ctx.sampleRate / this.node.fftSize
      const db = rmsDb(this.time)
      // パワーで 0.2 秒ほどならす
      const p = Number.isFinite(db) ? Math.pow(10, db / 10) : 0
      const prevP = Number.isFinite(this.slowDb) ? Math.pow(10, this.slowDb / 10) : 0
      const sp = prevP + (p - prevP) * (1 - Math.exp(-dt / 0.2))
      this.slowDb = sp > 1e-12 ? 10 * Math.log10(sp) : -Infinity
      this.energyMeter.update(this.slowDb, dt)
      this.frame = {
        energy: this.energyMeter.energy,
        loudness: this.energyMeter.loudness,
        bass: this.norm.bass.update(bandPowerDb(this.freq, binHz, ...BANDS.bass), dt),
        mid: this.norm.mid.update(bandPowerDb(this.freq, binHz, ...BANDS.mid), dt),
        high: this.norm.high.update(bandPowerDb(this.freq, binHz, ...BANDS.high), dt),
        level: this.norm.level.update(db, dt),
        spectrum: this.specBytes,
      }
      updateSpectrum(this.freq, binHz, this.specState, dt)
      packSpectrum(this.specState, this.time, this.specBytes)
    }
    for (const fn of this.listeners) fn(this.frame)
  }
}
