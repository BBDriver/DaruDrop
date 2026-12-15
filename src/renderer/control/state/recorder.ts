// MIX の録音（F-1）。マスターの音を PCM にしてメイン側へ送り、曲が変わったら区切りを送る。
import { create } from 'zustand'
import { encodePcm, type RecordStatus } from '@shared/recording'
import workletUrl from '../../audio/recorder.worklet.js?url'
import { player, usePlayer } from './player'
import { useLibrary } from './library'

interface RecorderState {
  status: RecordStatus
  /** 録音を始めた時刻（performance.now()） */
  startedAt: number
  /** 始める・止めるの途中 */
  busy: boolean
  error: string | null
}

const idle: RecordStatus = { recording: false, path: null, seconds: 0, bytes: 0, stoppedReason: null }
export const useRecorder = create<RecorderState>(() => ({ status: idle, startedAt: 0, busy: false, error: null }))

let stopTap: (() => Promise<void>) | null = null
let frames = 0
let unsubTrack: (() => void) | null = null

const markCurrent = (trackId: string | null): void => {
  if (!trackId) return
  const t = useLibrary.getState().tracks[trackId]
  void window.daru.record.mark({ sec: frames / player.sampleRate, title: t?.title || '(unknown)', artist: t?.artist || '' })
}

async function cleanup(): Promise<void> {
  unsubTrack?.()
  unsubTrack = null
  const s = stopTap
  stopTap = null
  if (s) await s()
}

export async function startRecording(): Promise<void> {
  const st = useRecorder.getState()
  if (st.busy || st.status.recording) return
  useRecorder.setState({ busy: true, error: null })
  try {
    const L = useLibrary.getState()
    const pid = usePlayer.getState().playlistId ?? L.settings.lastPlaylistId
    const name = pid ? L.playlists.find((p) => p.id === pid)?.name ?? null : null
    const status = await window.daru.record.start({ sampleRate: player.sampleRate, playlistName: name })
    const bits = useLibrary.getState().settings.recordBits === 16 ? 16 : 24
    frames = 0
    stopTap = await player.startRecordingTap(workletUrl, (l, r) => {
      frames += l.length
      window.daru.record.append(encodePcm(l, r, bits))
    })
    markCurrent(usePlayer.getState().currentTrackId)
    unsubTrack = usePlayer.subscribe((s, prev) => {
      if (s.currentTrackId !== prev.currentTrackId) markCurrent(s.currentTrackId)
    })
    useRecorder.setState({ status, startedAt: performance.now(), busy: false })
  } catch (e) {
    await cleanup()
    await window.daru.record.stop().catch(() => {})
    useRecorder.setState({ busy: false, error: (e as Error).message })
  }
}

export async function stopRecording(): Promise<void> {
  if (useRecorder.getState().busy) return
  useRecorder.setState({ busy: true })
  await cleanup()
  const status = await window.daru.record.stop()
  useRecorder.setState({ status, busy: false })
}

// メイン側で止まったとき（空き容量など）
window.daru.record.onStatus((s) => {
  if (!s.recording && useRecorder.getState().status.recording) {
    void cleanup()
    useRecorder.setState({ status: s, error: s.stoppedReason })
  } else useRecorder.setState({ status: s })
})
