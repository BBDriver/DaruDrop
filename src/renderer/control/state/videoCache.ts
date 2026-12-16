// VJ 用に作り直す順番待ち（操作画面で裏で1本ずつ）。シーン・既定の重ね・曲の MV で使っている動画だけを作り直す
import { create } from 'zustand'
import type { Layer } from '@shared/layers'
import { isMp4Like, type VideoCacheProgress } from '@shared/videoCache'
import { transcode } from '../../video/transcoder'
import { useLibrary } from './library'

interface VideoCacheState {
  /** 素材の相対パス → 進み具合 */
  progress: Record<string, VideoCacheProgress>
}

export const useVideoCache = create<VideoCacheState>(() => ({ progress: {} }))

function setProgress(p: VideoCacheProgress): void {
  useVideoCache.setState((s) => ({ progress: { ...s.progress, [p.file]: p } }))
}

const queue: string[] = []
let running = false
let current: string | null = null
/** 使わなくなったら途中でやめる */
let wanted = new Set<string>()

/** レイヤーの中の動画のファイル（差し替えの候補も） */
function videoFiles(layers: Layer[]): string[] {
  const out: string[] = []
  for (const l of layers) if (l.kind === 'video') out.push(l.file, ...l.alts)
  return out
}

/** 今使っている動画（シーン・既定の重ね・曲の MV） */
export function usedVideos(): Set<string> {
  const { settings, tracks } = useLibrary.getState()
  const files = new Set<string>()
  for (const sc of settings.scenes ?? []) for (const f of videoFiles(sc.layers)) files.add(f)
  for (const f of videoFiles(settings.layers ?? [])) files.add(f)
  for (const t of Object.values(tracks)) if (t.mv?.file) files.add(t.mv.file)
  return new Set([...files].filter((f) => f && isMp4Like(f)))
}

/** 使っている動画のうち、まだ作り直していないものを順番待ちに入れる */
export async function ensureVideoCache(): Promise<void> {
  if (clearing) return
  wanted = usedVideos()
  for (const file of wanted) {
    if (queue.includes(file) || current === file) continue
    const have = useVideoCache.getState().progress[file]
    if (have && (have.state === 'ready' || have.state === 'unsupported' || have.state === 'failed')) continue
    const st = await window.daru.videoCache.status(file).catch(() => null)
    if (!st) continue
    if (st.ready.full && st.ready.prev) {
      setProgress({ file, state: 'ready', progress: 1 })
      continue
    }
    setProgress({ file, state: 'queued', progress: 0 })
    queue.push(file)
  }
  void run()
}

async function run(): Promise<void> {
  if (running) return
  running = true
  try {
    while (queue.length) {
      const file = queue.shift()!
      if (!wanted.has(file)) {
        useVideoCache.setState((s) => {
          const p = { ...s.progress }
          delete p[file]
          return { progress: p }
        })
        continue
      }
      current = file
      setProgress({ file, state: 'working', progress: 0 })
      const t0 = performance.now()
      try {
        let last = 0
        const r = await transcode(
          file,
          (p) => {
            // 画面の書き換えは 2% ごと
            if (p - last >= 0.02 || p >= 1) {
              last = p
              setProgress({ file, state: 'working', progress: p })
            }
          },
          () => !wanted.has(file),
        )
        setProgress({ file, state: r, progress: r === 'ready' ? 1 : 0, message: r === 'unsupported' ? 'この形式は作り直せません（H.264 の MP4 を勧めます）' : undefined })
        console.info(`[video-cache] ${file}：${r}（${((performance.now() - t0) / 1000).toFixed(1)} 秒）`)
      } catch (e) {
        const cancelled = (e as Error)?.message === 'cancelled'
        if (!cancelled) console.warn(`[video-cache] 作り直せません：${file}`, e)
        setProgress({ file, state: cancelled ? 'queued' : 'failed', progress: 0, message: cancelled ? undefined : String((e as Error)?.message ?? e) })
      } finally {
        current = null
      }
    }
  } finally {
    running = false
  }
}

/** 作り直した動画をすべて消す。作り直し中のものは止め、消し終わったら使っている動画をまた作り直す */
export async function clearVideoCache(): Promise<{ deleted: number; failed: number }> {
  clearing = true
  try {
    queue.length = 0
    wanted = new Set()
    // 作り直し中のものが止まるのを待つ
    for (let i = 0; i < 100 && running; i++) await new Promise((r) => setTimeout(r, 50))
    const r = await window.daru.videoCache.clear()
    useVideoCache.setState({ progress: {} })
    return r
  } finally {
    clearing = false
    void ensureVideoCache()
  }
}
let clearing = false

/** 設定・曲が変わったら、使っている動画を見直す */
let started = false
export function startVideoCache(): void {
  if (started) return
  started = true
  let timer: ReturnType<typeof setTimeout> | null = null
  const kick = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => void ensureVideoCache(), 1500)
  }
  useLibrary.subscribe((s, prev) => {
    if (s.settings !== prev.settings || s.tracks !== prev.tracks) kick()
  })
  kick()
}
