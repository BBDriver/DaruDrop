import { useEffect, useState } from 'react'
import { Panel } from '../components/Frame'
import { askConfirm } from '../components/ConfirmDialog'
import { clearVideoCache, useVideoCache } from '../state/videoCache'
import { useLayers } from '../state/layers'
import { SyncSettings } from '../components/SyncTest'
import { EqPanel } from '../components/EqPanel'
import type { DisplayInfo } from '@shared/output'
import { useLibrary } from '../state/library'
import { useShaders } from '../state/shaders'
import { useSystemStats } from '../state/systemStats'
import { memoryTrend } from '@shared/stats'
import { usePlayer } from '../state/player'
import { playAudition, setAudition, stopAudition, useAudition, type AuditionSource } from '../state/audition'
import type { Settings, TempoEngine } from '@shared/types'
import { FALLBACK_BPM, LENGTH_BARS, PRESETS, type PresetId } from '@shared/transition'

interface OutputDevice {
  deviceId: string
  label: string
}

async function listOutputDevices(): Promise<OutputDevice[]> {
  const all = await navigator.mediaDevices.enumerateDevices()
  return all
    .filter((d) => d.kind === 'audiooutput' && d.deviceId !== 'default' && d.deviceId !== 'communications')
    .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `出力デバイス ${i + 1}` }))
}

export function SettingsScreen() {
  const settings = useLibrary((s) => s.settings)
  const updateSettings = useLibrary((s) => s.updateSettings)
  const rescan = useLibrary((s) => s.rescan)
  const busy = useLibrary((s) => !!s.importProgress)
  const [devices, setDevices] = useState<OutputDevice[]>([])

  useEffect(() => {
    const load = (): void => void listOutputDevices().then(setDevices)
    load()
    navigator.mediaDevices.addEventListener('devicechange', load)
    return () => navigator.mediaDevices.removeEventListener('devicechange', load)
  }, [])

  const missing =
    settings.audioOutputDeviceId !== '' && !devices.some((d) => d.deviceId === settings.audioOutputDeviceId)

  return (
    <div className="settings">
      <SettingsIndex />
      <Panel label="AUDIO">
        <div className="form-row">
          <span className="label">OUTPUT DEVICE</span>
          <select
            className="input"
            value={settings.audioOutputDeviceId}
            onChange={(e) => updateSettings({ audioOutputDeviceId: e.target.value })}
          >
            <option value="">既定のデバイス（Windowsの設定に従う）</option>
            {devices.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label}
              </option>
            ))}
            {missing && <option value={settings.audioOutputDeviceId}>（見つからないデバイス）</option>}
          </select>
        </div>
        <div className="form-row">
          <span className="label">MASTER VOLUME</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={settings.masterVolume}
            onChange={(e) => updateSettings({ masterVolume: Number(e.target.value) })}
          />
          <span className="mono small">{Math.round(settings.masterVolume * 100)}</span>
        </div>
        <div className="form-row">
          <span className="label">REPEAT</span>
          <button
            className={`btn ${settings.repeat ? 'is-on' : ''}`}
            onClick={() => updateSettings({ repeat: !settings.repeat })}
          >
            {settings.repeat ? 'ON' : 'OFF'}
          </button>
          <span className="small dim">プレイリストの最後まで行ったら先頭に戻る</span>
        </div>
        <SyncSettings />
      </Panel>

      <EqPanel />

      <Panel label="LIBRARY">
        <div className="form-row form-row--top">
          <span className="label">MUSIC FOLDERS</span>
          <div>
            {settings.musicFolders.length === 0 ? (
              <span className="small dim">まだありません（LIBRARYの「+ ADD FOLDER」で追加）</span>
            ) : (
              <ul className="folder-list">
                {settings.musicFolders.map((f) => (
                  <li key={f} className="mono small">
                    <span className="ellipsis">{f}</span>
                    <button
                      className="icon-btn"
                      title="一覧から外す（曲データは残ります）"
                      onClick={() =>
                        updateSettings({ musicFolders: settings.musicFolders.filter((x) => x !== f) })
                      }
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        <div className="form-row">
          <span className="label">RESCAN</span>
          <button className="btn" onClick={() => void rescan()} disabled={busy || settings.musicFolders.length === 0}>
            {busy ? 'SCANNING…' : 'RESCAN FOLDERS'}
          </button>
          <span className="small dim">追加・変更された曲を取り込み直す</span>
        </div>
      </Panel>

      <OutputSettings />
      <ShaderSettings />
      <LayerSettings />
      <MixSettings />
      <TempoSettings />

      <AutoVjSettings />
      <RecordSettings />
      <SystemSettings />
    </div>
  )
}

function MixSettings() {
  const settings = useLibrary((s) => s.settings)
  const updateSettings = useLibrary((s) => s.updateSettings)
  const savedCount = useLibrary((s) => Object.keys(s.transitions).length)
  const bars = settings.mixDefaultBars
  const sec = Math.round(((bars * 4 * 60) / FALLBACK_BPM) * 10) / 10

  return (
    <Panel label="MIX">
      <div className="form-row">
        <span className="label">DEFAULT TYPE</span>
        <select
          className="input"
          value={settings.mixDefaultPreset}
          onChange={(e) => updateSettings({ mixDefaultPreset: e.target.value as PresetId | 'auto' })}
        >
          <option value="auto">AUTO</option>
          {PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
        <span className="small dim">曲の組ごとに設定していないつなぎで使う</span>
      </div>
      <div className="form-row form-row--stack">
        <span className="label">DEFAULT LENGTH</span>
        <div className="btn-row">
          {LENGTH_BARS.map((n) => (
            <button
              key={n}
              className={`btn ${bars === n ? 'is-on' : ''}`}
              disabled={settings.mixDefaultPreset === 'none' || settings.mixDefaultPreset === 'auto'}
              onClick={() => updateSettings({ mixDefaultBars: n })}
            >
              {n}
            </button>
          ))}
        </div>
        <span className="small dim">{`小節（${FALLBACK_BPM} BPM なら約 ${sec} 秒。曲の BPM で数える）`}</span>
      </div>
      <div className="form-row">
        <span className="label">SAVED PAIRS</span>
        <span className="mono">{savedCount}</span>
        <span className="small dim">LIBRARY の NEXT MIX 列・LIVE の NEXT MIX で曲の組ごとに変えられる</span>
      </div>
      <div className="form-row form-row--stack">
        <span className="label">TEMPO GAP</span>
        <div className="btn-row">
          {[4, 6, 8, 10, 12].map((n) => (
            <button
              key={n}
              className={`btn ${settings.beatMatchMaxPct === n ? 'is-on' : ''}`}
              onClick={() => updateSettings({ beatMatchMaxPct: n })}
            >
              {`±${n}%`}
            </button>
          ))}
        </div>
        <span className="small dim">テンポ差がこれを超える組は、LIBRARY の MATCH に「BPM差」と出し、AUTO のつなぎはエコーで切る。ビートマッチングはテンポ差に関係なく、つなぎの間は抜ける曲を入る曲の BPM にする（曲の組ごとに OFF にできる）</span>
      </div>
    </Panel>
  )
}

const ENGINES: { id: TempoEngine; label: string; note: string }[] = [
  { id: 'auto', label: 'AUTO', note: 'すぐ要るときは SoundTouch で作って鳴らし、裏で Rubber Band でも作って、できたら差し替える' },
  { id: 'soundtouch', label: 'SOUNDTOUCH', note: 'LGPL-2.1・軽い（8小節で約0.2秒）' },
  { id: 'rubberband', label: 'RUBBER BAND', note: 'GPLv2・重い（8小節で約5秒）' },
]

/** テンポ伸縮のエンジン（ふだんは AUTO で両方を使い分ける）と聞き比べ */
function TempoSettings() {
  const settings = useLibrary((s) => s.settings)
  const updateSettings = useLibrary((s) => s.updateSettings)
  const tracks = useLibrary((s) => s.tracks)
  const currentTrackId = usePlayer((s) => s.currentTrackId)
  const a = useAudition()
  const candidates = Object.values(tracks)
    .filter((t) => t.bpm)
    .sort((x, y) => (x.title ?? '').localeCompare(y.title ?? ''))
  const trackId = a.trackId ?? currentTrackId ?? candidates[0]?.id ?? null
  useEffect(() => {
    if (!a.trackId && trackId) useAudition.setState({ trackId })
  }, [a.trackId, trackId])
  useEffect(() => () => stopAudition(), [])

  const sources: { id: AuditionSource; label: string }[] = [
    { id: 'original', label: 'ORIGINAL' },
    { id: 'soundtouch', label: 'SOUNDTOUCH' },
    { id: 'rubberband', label: 'RUBBER BAND' },
  ]
  return (
    <Panel label="TEMPO STRETCH">
      <div className="form-row form-row--stack">
        <span className="label">ENGINE</span>
        <div className="btn-row">
          {ENGINES.map((e) => (
            <button
              key={e.id}
              className={`btn ${settings.stretchMode === e.id ? 'is-on' : ''}`}
              title={e.note}
              onClick={() => updateSettings({ stretchMode: e.id })}
            >
              {e.label}
            </button>
          ))}
        </div>
        <span className="small dim">ビートマッチングとプレイリストの BPM 変更で使う。AUTO：すぐ要るときは SoundTouch（速い）、時間があれば Rubber Band（音がよい）に差し替える</span>
      </div>
      <div className="form-row form-row--stack">
        <span className="label">COMPARE</span>
        <select className="input" value={trackId ?? ''} onChange={(e) => setAudition({ trackId: e.target.value })}>
          {candidates.length === 0 && <option value="">（BPM の分かる曲がない）</option>}
          {candidates.map((t) => (
            <option key={t.id} value={t.id}>
              {`${t.title ?? t.filePath} · ${t.bpm} BPM`}
            </option>
          ))}
        </select>
      </div>
      <div className="form-row form-row--stack">
        <span className="label">SPEED</span>
        <div className="btn-row">
          {[-8, -4, -2, 2, 4, 8].map((n) => (
            <button key={n} className={`btn ${a.pct === n ? 'is-on' : ''}`} onClick={() => setAudition({ pct: n })}>
              {`${n > 0 ? '+' : ''}${n}%`}
            </button>
          ))}
        </div>
        <span className="small dim">曲の 1/3 あたりから 8 小節をくり返す。切り替えても同じ位置から続く</span>
      </div>
      <div className="form-row form-row--stack">
        <span className="label">LISTEN</span>
        <div className="btn-row">
          {sources.map((src) => (
            <button
              key={src.id}
              className={`btn ${a.playing === src.id ? 'is-on' : ''}`}
              disabled={!trackId || a.busy.includes(src.id)}
              onClick={() => void playAudition(src.id)}
            >
              {a.busy.includes(src.id) ? `${src.label} …` : `▶ ${src.label}`}
            </button>
          ))}
          <button className="btn" disabled={!a.playing} onClick={stopAudition}>
            ■ STOP
          </button>
        </div>
        <span className="small dim">
          {a.error ??
            ((['soundtouch', 'rubberband'] as const)
              .filter((k) => a.renderMs[k] !== undefined)
              .map((k) => `${k === 'soundtouch' ? 'SoundTouch' : 'Rubber Band'} ${a.renderMs[k]}ms`)
              .join(' · ') ||
              '再生中の曲は一時停止する')}
        </span>
      </div>
    </Panel>
  )
}

function OutputSettings() {
  const settings = useLibrary((s) => s.settings)
  const updateSettings = useLibrary((s) => s.updateSettings)
  const output = useShaders((s) => s.output)
  const stats = useShaders((s) => s.stats)
  const [displays, setDisplays] = useState<DisplayInfo[]>([])

  useEffect(() => {
    void window.daru.output.listDisplays().then(setDisplays)
  }, [output])

  return (
    <Panel label="OUTPUT">
      <div className="form-row">
        <span className="label">MONITOR</span>
        <select
          className="input"
          value={settings.outputDisplayId ?? ''}
          onChange={(e) => updateSettings({ outputDisplayId: e.target.value === '' ? null : Number(e.target.value) })}
        >
          <option value="">自動（操作画面と別のモニター）</option>
          {displays.map((d, i) => (
            <option key={d.id} value={d.id}>
              {`${i + 1}: ${d.label} ${d.width}×${d.height}${d.primary ? '（メイン）' : ''}${d.hasControl ? '（操作画面）' : ''}`}
            </option>
          ))}
        </select>
        <span className="mono small dim">{displays.length} DISPLAYS</span>
      </div>
      <div className="form-row">
        <span className="label">WINDOW</span>
        <div className="btn-row">
          <button
            className={`btn ${output.open ? 'is-on' : ''}`}
            onClick={() => void (output.open ? window.daru.output.close() : window.daru.output.connect())}
          >
            {output.open ? 'OPEN' : 'CLOSED'}
          </button>
          <button
            className={`btn ${output.fullscreen ? 'is-on' : ''}`}
            onClick={() => void window.daru.output.setFullscreen()}
          >
            FULLSCREEN
          </button>
        </div>
        <span className="small dim">F キーでも切り替え</span>
      </div>
      <div className="form-row form-row--stack">
        <span className="label">RENDER SCALE</span>
        <select
          className="input settings__scale"
          value={settings.renderScale}
          onChange={(e) => updateSettings({ renderScale: Number(e.target.value) })}
        >
          {[1, 0.75, 0.5, 0.35].map((v) => (
            <option key={v} value={v}>
              {Math.round(v * 100)}%
            </option>
          ))}
        </select>
        <span className="small dim">重いシェーダーで FPS が落ちるときに下げる（シェーダーの JSON の "renderScale" でも下げられる）</span>
      </div>
      <div className="form-row form-row--stack">
        <span className="label">AUTO SCALE</span>
        <div className="btn-row">
          <button className={`btn ${settings.renderAuto ? 'is-on' : ''}`} onClick={() => updateSettings({ renderAuto: !settings.renderAuto })}>
            {settings.renderAuto ? 'ON' : 'OFF'}
          </button>
          <select className="input settings__scale settings__scale--min" value={settings.renderAutoMin} onChange={(e) => updateSettings({ renderAutoMin: Number(e.target.value) })} disabled={!settings.renderAuto} aria-label="下げ止まり">
            {[1, 0.75, 0.5, 0.35].map((v) => (
              <option key={v} value={v}>
                下げ止まり {Math.round(v * 100)}%
              </option>
            ))}
          </select>
        </div>
        <span className="small dim">2 秒続けて 55 FPS を下回ったら 1 段下げ、余裕が続いたら戻す</span>
      </div>
      <div className="form-row">
        <span className="label">FPS</span>
        <button
          className={`btn ${settings.showFps ? 'is-on' : ''}`}
          onClick={() => updateSettings({ showFps: !settings.showFps })}
        >
          {settings.showFps ? 'SHOW' : 'HIDE'}
        </button>
        <span className="mono small">
          {stats ? `${stats.fps} FPS · ${stats.width}×${stats.height} · ×${stats.scale}${stats.auto ? '（AUTO で下げている）' : ''}` : '—'}
        </span>
      </div>
    </Panel>
  )
}

function ShaderSettings() {
  const settings = useLibrary((s) => s.settings)
  const updateSettings = useLibrary((s) => s.updateSettings)
  const folder = useShaders((s) => s.folder)
  const count = useShaders((s) => s.list.length)

  return (
    <Panel label="SHADERS">
      <div className="form-row form-row--top">
        <span className="label">FOLDER</span>
        <div>
          <div className="mono small ellipsis" title={folder}>
            {folder}
          </div>
          <div className="small dim">
            {count} SHADERS{settings.shaderFolder === '' ? '（既定のフォルダ）' : ''}
          </div>
        </div>
        <span />
      </div>
      <div className="form-row">
        <span className="label">CHANGE</span>
        <div className="btn-row">
          <button className="btn" onClick={() => void window.daru.shaders.pickFolder()}>
            CHOOSE…
          </button>
          <button className="btn" onClick={() => void window.daru.shaders.openFolder()}>
            OPEN
          </button>
          <button
            className="btn"
            disabled={settings.shaderFolder === ''}
            onClick={() => updateSettings({ shaderFolder: '' })}
          >
            DEFAULT
          </button>
        </div>
        <span />
      </div>
      <div className="form-row">
        <span className="label">HOT RELOAD</span>
        <button
          className={`btn ${settings.hotReload ? 'is-on' : ''}`}
          onClick={() => updateSettings({ hotReload: !settings.hotReload })}
        >
          {settings.hotReload ? 'ON' : 'OFF'}
        </button>
        <span className="small dim">保存したらすぐ映像に反映する</span>
      </div>
      <BundledRow />
      <div className="form-row">
        <span className="label">LIVE CODE</span>
        <button className={`btn ${settings.liveCodeKeep ? 'is-on' : ''}`} onClick={() => updateSettings({ liveCodeKeep: !settings.liveCodeKeep })}>
          {settings.liveCodeKeep ? 'KEEP' : 'HIDE'}
        </button>
        <span className="small dim">LIVE CODE を抜けたあと、出力に重ねたコードを次に切り替わるまで残すか（KEEP）すぐ消すか</span>
      </div>
    </Panel>
  )
}

/** 同梱のシェーダーのうち、フォルダに無いものだけコピーする（新しく増えた見本を入れる） */
function BundledRow() {
  const [msg, setMsg] = useState('')
  return (
    <div className="form-row">
      <span className="label">SAMPLES</span>
      <button
        className="btn"
        onClick={() =>
          void window.daru.shaders.addBundled().then(
            (n) => setMsg(n > 0 ? `${n} 本を足しました` : '足すものはありません（全部あります）'),
            (e: Error) => setMsg(`足せませんでした：${e.message}`),
          )
        }
      >
        ADD MISSING
      </button>
      <span className="small dim">{msg || '同梱の見本のうち、フォルダに無いものだけコピーする（同じ名前のファイルは上書きしない）'}</span>
    </div>
  )
}

/** LAYERS：素材フォルダと、全体の仕上げのオート（L-1・V-5） */
function LayerSettings() {
  const settings = useLibrary((s) => s.settings)
  const updateSettings = useLibrary((s) => s.updateSettings)
  const media = useLayers((s) => s.media)
  const images = media?.files.filter((f) => f.kind === 'image').length ?? 0
  const fonts = media?.files.filter((f) => f.kind === 'font').length ?? 0
  return (
    <Panel label="LAYERS">
      <div className="form-row form-row--top">
        <span className="label">MEDIA</span>
        <div>
          <div className="mono small ellipsis" title={media?.folder}>
            {media?.folder ?? '—'}
          </div>
          <div className="small dim">
            画像 {images} · フォント {fonts}
            {settings.mediaFolder === '' ? '（既定のフォルダ）' : ''} · アプリは読むだけ
          </div>
        </div>
        <span />
      </div>
      <div className="form-row">
        <span className="label">CHANGE</span>
        <div className="btn-row">
          <button className="btn" onClick={() => void window.daru.media.pickFolder()}>
            CHOOSE…
          </button>
          <button className="btn" onClick={() => void window.daru.media.openFolder()}>
            OPEN
          </button>
          <button className="btn" disabled={settings.mediaFolder === ''} onClick={() => updateSettings({ mediaFolder: '' })}>
            DEFAULT
          </button>
        </div>
        <span />
      </div>
      <div className="form-row">
        <span className="label">FX AUTO</span>
        <button className={`btn ${settings.fxAuto ? 'is-on' : ''}`} onClick={() => updateSettings({ fxAuto: !settings.fxAuto })}>
          {settings.fxAuto ? 'ON' : 'OFF'}
        </button>
        <span className="small dim">ドロップでフラッシュとグリッチ、拍で少し RGB、つなぎのカットでグリッチ</span>
      </div>
      <div className="form-row form-row--stack">
        <span className="label">FX AMOUNT</span>
        <div className="btn-row">
          {[0.3, 0.5, 0.7, 1].map((v) => (
            <button key={v} className={`btn ${Math.abs(settings.fxAutoAmount - v) < 1e-9 ? 'is-on' : ''}`} onClick={() => updateSettings({ fxAutoAmount: v })}>
              {Math.round(v * 100)}%
            </button>
          ))}
        </div>
        <span className="small dim">オートでかける仕上げの強さ（手で押すパッドはいつも 100%）</span>
      </div>
      <VideoCacheRow />
    </Panel>
  )
}

/** VJ 用に作り直した動画（アプリのデータフォルダの video-cache/）の大きさと、すべて消すボタン */
function VideoCacheRow() {
  const [usage, setUsage] = useState<{ bytes: number; videos: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  // 作り直しが進んだら数え直す
  const progress = useVideoCache((s) => s.progress)
  const working = Object.values(progress).filter((p) => p.state === 'working' || p.state === 'queued').length
  useEffect(() => {
    let alive = true
    const load = (): void => void window.daru.videoCache.usage().then((u) => alive && setUsage(u)).catch(() => {})
    load()
    const off = window.daru.videoCache.onChanged(load)
    const timer = setInterval(load, 5000)
    return () => {
      alive = false
      off()
      clearInterval(timer)
    }
  }, [])
  const clear = async (): Promise<void> => {
    const ok = await askConfirm({
      title: 'CLEAR VIDEO CACHE',
      message: `VJ 用に作り直した動画（${usage?.videos ?? 0} 本・${formatBytes(usage?.bytes ?? 0)}）をすべて消しますか？\n素材フォルダの元の動画は消えません。シーンや MV で使っている動画は、裏でまた作り直します（それまでは元のファイルのまま流します）。`,
      okLabel: 'CLEAR',
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    setNote('')
    try {
      const r = await clearVideoCache()
      setNote(r.failed ? `${r.failed} 個のファイルを消せませんでした（使っている途中かもしれません。もう一度押してください）` : '消しました')
    } catch (e) {
      setNote(`消せませんでした：${String((e as Error)?.message ?? e)}`)
    } finally {
      setBusy(false)
      void window.daru.videoCache.usage().then(setUsage).catch(() => {})
    }
  }
  return (
    <div className="form-row form-row--stack">
      <span className="label">VIDEO CACHE</span>
      <div className="btn-row">
        <span className="mono">{usage ? `${formatBytes(usage.bytes)} · ${usage.videos} 本` : '—'}</span>
        <button className="btn" disabled={busy || !usage || usage.bytes === 0} onClick={() => void clear()}>
          {busy ? 'CLEARING…' : 'CLEAR'}
        </button>
      </div>
      <span className="small dim">
        途切れずに流すために MP4・MOV を作り直したもの（アプリのデータフォルダ）。消しても元の動画は残ります
        {working ? ` · 作り直し中 ${working} 本` : ''}
        {note ? ` · ${note}` : ''}
      </span>
    </div>
  )
}

function formatBytes(b: number): string {
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(2)} GB`
  if (b >= 1024 ** 2) return `${Math.round(b / 1024 ** 2)} MB`
  if (b >= 1024) return `${Math.round(b / 1024)} KB`
  return `${b} B`
}

/** AUTO VJ：間隔、変化の閾値、静かな区間、同じシェーダーを避ける回数（F-19） */
function AutoVjSettings() {
  const settings = useLibrary((s) => s.settings)
  const updateSettings = useLibrary((s) => s.updateSettings)
  const choice = (label: string, note: string, values: number[], cur: number, fmt: (v: number) => string, patch: (v: number) => Partial<Settings>) => (
    <div className="form-row form-row--stack">
      <span className="label">{label}</span>
      <div className="btn-row">
        {values.map((v) => (
          <button key={v} className={`btn ${Math.abs(cur - v) < 1e-9 ? 'is-on' : ''}`} onClick={() => updateSettings(patch(v))}>
            {fmt(v)}
          </button>
        ))}
      </div>
      <span className="small dim">{note}</span>
    </div>
  )
  return (
    <Panel label="AUTO VJ">
      <div className="form-row">
        <span className="label">AUTO VJ</span>
        <button className={`btn ${settings.autoVj ? 'is-on' : ''}`} onClick={() => updateSettings({ autoVj: !settings.autoVj })}>
          {settings.autoVj ? 'ON' : 'OFF'}
        </button>
        <span className="small dim">A キーでも切り替えられる</span>
      </div>
      {choice('INTERVAL', '安定しているときに切り替える間隔（小節）。盛り上がりが急に変わったときは 4・8 小節に縮める', [8, 16, 32], settings.autoVjIntervalBars, (v) => `${v} BAR`, (v) => ({ autoVjIntervalBars: v }))}
      {choice('CHANGE', '直近1小節の大きさが、直近8小節の平均からこれだけ上下したら「急な変化」とみなす', [20, 30, 40, 50], settings.autoVjChangePct, (v) => `±${v}%`, (v) => ({ autoVjChangePct: v }))}
      {choice('QUIET', '盛り上がりがこれより低いと静かな区間：切り替えを最大32小節まで延ばし、8小節ごとに色と速さだけ変える', [0.2, 0.3, 0.4], settings.autoVjQuietEnergy, (v) => v.toFixed(1), (v) => ({ autoVjQuietEnergy: v }))}
      <div className="form-row form-row--stack">
        <span className="label">TRANSITION</span>
        <div className="btn-row">
          {(['auto', 'fade', 'zoom', 'glitch', 'flash'] as const).map((v) => (
            <button key={v} className={`btn ${settings.vjTransition === v ? 'is-on' : ''}`} onClick={() => updateSettings({ vjTransition: v })}>
              {v.toUpperCase()}
            </button>
          ))}
        </div>
        <span className="small dim">映像の切り替え方。AUTO：ドロップは白飛び、盛り上がりはズーム、つなぎのカット・エコーはグリッチ、ほかはクロスフェード</span>
      </div>
      {choice('AVOID', '直近この回数に使ったシェーダーは選ばない（数が足りなければゆるめる）', [1, 2, 3, 4], settings.autoVjAvoidRecent, (v) => `${v}`, (v) => ({ autoVjAvoidRecent: v }))}
    </Panel>
  )
}

/** RECORD：録音の保存先と形式（F-1） */
function RecordSettings() {
  const settings = useLibrary((s) => s.settings)
  const updateSettings = useLibrary((s) => s.updateSettings)
  const [def, setDef] = useState('')
  useEffect(() => {
    void window.daru.record.defaultFolder().then(setDef)
  }, [])
  const folder = settings.recordFolder || def
  const perHour = (48000 * 2 * (settings.recordBits / 8) * 3600) / 1e9
  return (
    <Panel label="RECORD">
      <div className="form-row form-row--top">
        <span className="label">FOLDER</span>
        <div>
          <div className="mono small ellipsis" title={folder}>{folder || '—'}</div>
          <div className="small dim">{settings.recordFolder === '' ? '（既定のフォルダ）' : ''} LIVE の REC で、スピーカーに出している音を WAV に書く。曲の一覧（.cue）も同じ名前で残す</div>
        </div>
        <span />
      </div>
      <div className="form-row">
        <span className="label">CHANGE</span>
        <div className="btn-row">
          <button className="btn" onClick={() => void window.daru.record.pickFolder()}>CHOOSE…</button>
          <button className="btn" onClick={() => void window.daru.record.openFolder()}>OPEN</button>
          <button className="btn" disabled={settings.recordFolder === ''} onClick={() => updateSettings({ recordFolder: '' })}>DEFAULT</button>
        </div>
        <span />
      </div>
      <div className="form-row form-row--stack">
        <span className="label">FORMAT</span>
        <div className="btn-row">
          {([24, 16] as const).map((b) => (
            <button key={b} className={`btn ${settings.recordBits === b ? 'is-on' : ''}`} onClick={() => updateSettings({ recordBits: b })}>WAV {b}bit</button>
          ))}
        </div>
        <span className="small dim">1 時間 約 {perHour.toFixed(2)} GB。空きが 2 GB を切ったら止める</span>
      </div>
    </Panel>
  )
}

/** SYSTEM：長く動かしたときの様子（F-7）。数時間流しても、メモリが増え続けないかを見る */
function SystemSettings() {
  const { samples, heapMb, processes, silenceEvents } = useSystemStats()
  const fps = useShaders((s) => s.stats?.fps ?? null)
  const [, tick] = useState(0)
  useEffect(() => {
    const id = window.setInterval(() => tick((n) => n + 1), 1000)
    return () => window.clearInterval(id)
  }, [])
  const last = samples[samples.length - 1]
  const trend = memoryTrend(samples)
  const up = performance.now() / 1000
  const hms = [up / 3600, (up / 60) % 60, up % 60].map((v) => String(Math.floor(v)).padStart(2, '0')).join(':')
  const W = 360
  const H = 48
  const lo = Math.min(...samples.map((s) => s.memoryMb), Infinity)
  const hi = Math.max(...samples.map((s) => s.memoryMb), -Infinity)
  const span = Math.max(50, hi - lo)
  const pts = samples.map((s, i) => `${((i / Math.max(1, samples.length - 1)) * W).toFixed(1)},${(H - 4 - ((s.memoryMb - lo) / span) * (H - 8)).toFixed(1)}`).join(' ')
  return (
    <Panel label="SYSTEM">
      <div className="sysstats">
        <div><b className="mono">{last ? `${last.memoryMb} MB` : '—'}</b><span className="label">MEMORY · {processes} PROC</span></div>
        <div><b className="mono">{fps != null ? `${(1000 / Math.max(1, fps)).toFixed(1)} ms` : '—'}</b><span className="label">FRAME{fps != null ? ` · ${fps} FPS` : ''}</span></div>
        <div><b className="mono">{silenceEvents}</b><span className="label">SILENCE</span></div>
        <div><b className="mono">{hms}</b><span className="label">UPTIME</span></div>
      </div>
      <div className="form-row form-row--top">
        <span className="label">TREND</span>
        <div>
          <svg className="sysstats__graph" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="メモリの移り変わり">
            {samples.length > 1 && <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />}
          </svg>
          <div className="small dim">
            {trend == null ? '30 分ほど動かすと、増え方が出ます' : `直近 30 分の増え方：${trend >= 0 ? '+' : ''}${trend.toFixed(0)} MB/時${trend > 100 ? '（増え続けているかもしれません）' : ''}`}
            {heapMb != null ? ` · 操作画面の JS ${heapMb} MB` : ''}
          </div>
        </div>
        <span />
      </div>
      <div className="small dim">MEMORY はアプリの全プロセスの合計（10 秒ごと、直近 2 時間）。SILENCE は「鳴らしているのに音が出ていない」を見つけた回数</div>
    </Panel>
  )
}

/** 上の見出しの一覧：押すとその項目へ飛ぶ */
const SECTIONS = ['AUDIO', 'EQUALIZER', 'LIBRARY', 'OUTPUT', 'SHADERS', 'LAYERS', 'MIX', 'TEMPO STRETCH', 'AUTO VJ', 'RECORD', 'SYSTEM']
function SettingsIndex() {
  const go = (label: string): void => {
    const el = document.querySelector(`.settings [data-panel="${label}"]`)
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  return (
    <nav className="settings__index" aria-label="設定の項目">
      {SECTIONS.map((l) => (
        <button key={l} className="settings__jump" onClick={() => go(l)}>
          {l}
        </button>
      ))}
    </nav>
  )
}
