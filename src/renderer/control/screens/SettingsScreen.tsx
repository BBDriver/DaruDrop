import { useEffect, useState } from 'react'
import { Panel } from '../components/Frame'
import { SyncSettings } from '../components/SyncTest'
import type { DisplayInfo } from '@shared/output'
import { useLibrary } from '../state/library'
import { useShaders } from '../state/shaders'
import { usePlayer } from '../state/player'
import { playAudition, setAudition, stopAudition, useAudition, type AuditionSource } from '../state/audition'
import type { TempoEngine } from '@shared/types'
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
      <MixSettings />
      <TempoSettings />

      <Panel label="AUTO VJ" className="is-pending">
        <span className="small dim">ステップ6：間隔、変化の閾値、静かな区間、同じシェーダーを避ける回数</span>
      </Panel>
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
          <option value="auto">AUTO：2曲の BPM・キー・曲尾と曲頭の大きさから選ぶ</option>
          {PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {`${p.label}：${p.note}`}
            </option>
          ))}
        </select>
        <span className="small dim">曲の組ごとに設定していないつなぎで使う</span>
      </div>
      <div className="form-row">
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
        <span className="label">BEAT MATCH</span>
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
        <span className="small dim">テンポ差がこれ以内なら、入る曲を伸縮して拍をそろえる（曲の組ごとに OFF にできる）</span>
      </div>
    </Panel>
  )
}

const ENGINES: { id: TempoEngine; label: string; note: string }[] = [
  { id: 'soundtouch', label: 'SOUNDTOUCH', note: 'LGPL-2.1・軽い（8小節で約0.2秒）' },
  { id: 'rubberband', label: 'RUBBER BAND', note: 'GPLv2・重い（8小節で約5秒）' },
]

/** テンポ伸縮のエンジンと聞き比べ（未決事項：耳で決める） */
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
              className={`btn ${settings.tempoEngine === e.id ? 'is-on' : ''}`}
              title={e.note}
              onClick={() => updateSettings({ tempoEngine: e.id })}
            >
              {e.label}
            </button>
          ))}
        </div>
        <span className="small dim">ビートマッチングで使う。下で聞き比べて、よい方を選ぶ（決まったらもう片方は外す）</span>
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
      <div className="form-row">
        <span className="label">RENDER SCALE</span>
        <select
          className="input"
          value={settings.renderScale}
          onChange={(e) => updateSettings({ renderScale: Number(e.target.value) })}
        >
          {[1, 0.75, 0.5, 0.35].map((v) => (
            <option key={v} value={v}>
              {Math.round(v * 100)}%
            </option>
          ))}
        </select>
        <span className="small dim">重いシェーダーで FPS が落ちるときに下げる</span>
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
          {stats ? `${stats.fps} FPS · ${stats.width}×${stats.height}` : '—'}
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
    </Panel>
  )
}
