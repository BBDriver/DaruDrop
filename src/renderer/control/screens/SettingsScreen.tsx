import { useEffect, useState } from 'react'
import { Panel } from '../components/Frame'
import type { DisplayInfo } from '@shared/output'
import { useLibrary } from '../state/library'
import { useShaders } from '../state/shaders'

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
        <div className="form-row">
          <span className="label">LATENCY OFFSET</span>
          <span className="small dim">ズレ補正と測定はステップ4で追加します</span>
        </div>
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

      {(
        [
          ['MIX', 'ステップ3：つなぎの既定長さ、未編集時のつなぎ方、ビートマッチング上限'],
          ['AUTO VJ', 'ステップ6：間隔、変化の閾値、静かな区間、同じシェーダーを避ける回数'],
        ] as const
      ).map(([label, note]) => (
        <Panel key={label} label={label} className="is-pending">
          <span className="small dim">{note}</span>
        </Panel>
      ))}
    </div>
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
