// 取り込み時の解析（F-05）を、裏で1曲ずつ順番に行う。
// 結果は tracks.json に保存し、解析済み（analyzedAt あり）の曲は二度と解析しない。
import { create } from 'zustand'
import { mediaUrl } from '@shared/ipc'
import type { Track, TrackPatch } from '@shared/types'
import type { AnalysisResult, AnalyzeRequest, AnalyzeResponse } from '../../analysis/protocol'
import { useLibrary } from './library'

/** essentia.js の拍の検出は 44.1kHz 前提 */
const SAMPLE_RATE = 44100

interface AnalysisState {
  /** 今解析している曲 */
  current: string | null
  /** 待っている曲（順番） */
  pending: string[]
  /** 起動してから解析し終えた数（進み具合の表示用） */
  done: number
  /** 解析をやり直す（TRACKS の「自動検出のやり直し」）。手で直した値も検出値に戻す */
  reanalyze(trackId: string): void
}

export const useAnalysis = create<AnalysisState>(() => ({
  current: null,
  pending: [],
  done: 0,
  reanalyze: (trackId) => enqueue(trackId, true),
}))

/** 手で直した値も上書きする曲 */
const forced = new Set<string>()
let worker: Worker | null = null
let jobSeq = 0
const jobs = new Map<number, (r: AnalyzeResponse) => void>()

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('../../analysis/analyzer.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (ev: MessageEvent<AnalyzeResponse>) => {
      const cb = jobs.get(ev.data.jobId)
      jobs.delete(ev.data.jobId)
      cb?.(ev.data)
    }
    worker.onerror = (ev) => {
      // ワーカーごと落ちた：待っている仕事はすべて失敗にして、次は作り直す
      console.warn('[analysis] ワーカーのエラー', ev.message)
      for (const [id, cb] of jobs) cb({ jobId: id, ok: false, error: ev.message || 'worker error' })
      jobs.clear()
      worker?.terminate()
      worker = null
    }
  }
  return worker
}

function runWorker(samples: Float32Array): Promise<AnalyzeResponse> {
  const jobId = ++jobSeq
  return new Promise((resolve) => {
    jobs.set(jobId, resolve)
    const req: AnalyzeRequest = { jobId, samples, sampleRate: SAMPLE_RATE }
    getWorker().postMessage(req, [samples.buffer])
  })
}

/** 音源を 44.1kHz・モノラルにする */
async function decodeMono(trackId: string): Promise<Float32Array> {
  const res = await fetch(mediaUrl(trackId))
  if (!res.ok) throw new Error(`読み込み失敗 (${res.status})`)
  const data = await res.arrayBuffer()
  const ctx = new OfflineAudioContext(1, 1, SAMPLE_RATE)
  const buf = await ctx.decodeAudioData(data)
  const out = new Float32Array(buf.length)
  const n = buf.numberOfChannels
  for (let c = 0; c < n; c++) {
    const ch = buf.getChannelData(c)
    for (let i = 0; i < ch.length; i++) out[i] += ch[i] / n
  }
  return out
}

/** 解析結果を、曲データに書き込む値にする。手で直した値は残す（force なら上書き） */
export function analysisPatch(t: Track, r: AnalysisResult, force: boolean): TrackPatch {
  const patch: TrackPatch = {
    detectedBpm: r.bpm,
    detectedKey: r.key,
    analyzedAt: new Date().toISOString(),
    analysisError: null,
  }
  const manualBpm = t.bpmSource === 'manual' || t.bpmSource === 'tap'
  const manualBeat = t.beatOffsetSource === 'manual'
  if (force || (!manualBpm && !manualBeat)) {
    patch.bpm = r.bpm
    patch.bpmSource = 'detected'
    patch.beatOffsetMs = r.beatOffsetMs
    patch.beatOffsetSource = 'auto'
    patch.beatGrid = r.beatGrid
  }
  if (force) patch.key = null
  return patch
}

let running = false

async function pump(): Promise<void> {
  if (running) return
  running = true
  try {
    for (;;) {
      const st = useAnalysis.getState()
      const id = st.pending[0]
      if (!id) break
      useAnalysis.setState({ current: id, pending: st.pending.slice(1) })
      const force = forced.delete(id)
      try {
        const samples = await decodeMono(id)
        const res = await runWorker(samples)
        const t = useLibrary.getState().tracks[id]
        if (!t) continue
        if (res.ok) {
          await window.daru.updateTrack(id, analysisPatch(t, res.result, force))
        } else {
          await window.daru.updateTrack(id, { analyzedAt: new Date().toISOString(), analysisError: res.error })
        }
      } catch (err) {
        // 読めない音源：失敗として記録し、次の曲へ（再解析はしない）
        await window.daru.updateTrack(id, {
          analyzedAt: new Date().toISOString(),
          analysisError: String(err instanceof Error ? err.message : err),
        })
      } finally {
        useAnalysis.setState((s) => ({ current: null, done: s.done + 1 }))
      }
      // 再生の邪魔をしないよう、曲の間で少し休む
      await new Promise((r) => setTimeout(r, 200))
    }
  } finally {
    running = false
  }
}

function enqueue(trackId: string, force = false): void {
  if (force) forced.add(trackId)
  const st = useAnalysis.getState()
  if (st.current === trackId && !force) return
  const pending = st.pending.filter((x) => x !== trackId)
  // やり直しは先頭に
  useAnalysis.setState({ pending: force ? [trackId, ...pending] : [...pending, trackId] })
  void pump()
}

/** 未解析の曲を探して並べる。起動時と、曲が増えたときに呼ぶ */
function scan(tracks: Record<string, Track>): void {
  const st = useAnalysis.getState()
  const queued = new Set(st.pending)
  if (st.current) queued.add(st.current)
  const add = Object.values(tracks)
    .filter((t) => t.analyzedAt === null && !queued.has(t.id))
    .sort((a, b) => a.addedAt.localeCompare(b.addedAt))
    .map((t) => t.id)
  if (add.length === 0) return
  useAnalysis.setState({ pending: [...st.pending, ...add] })
  void pump()
}

/** 解析を始める（ライブラリを読み込んだ後に1回呼ぶ） */
let started = false
export function startAnalysis(): void {
  if (started) return
  started = true
  scan(useLibrary.getState().tracks)
  useLibrary.subscribe((s, prev) => {
    if (s.tracks !== prev.tracks) scan(s.tracks)
  })
}
