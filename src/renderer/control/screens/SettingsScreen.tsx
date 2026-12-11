import { useEffect, useState } from 'react'
import { Panel } from '../components/Frame'
import { useLibrary } from '../state/library'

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
          <span className="small dim">ズレ補正と測定はステップ2・4で追加します</span>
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

      {(
        [
          ['OUTPUT', 'ステップ2：出力先モニター、解像度、FPS表示'],
          ['MIX', 'ステップ3：つなぎの既定長さ、未編集時のつなぎ方、ビートマッチング上限'],
          ['AUTO VJ', 'ステップ6：間隔、変化の閾値、静かな区間、同じシェーダーを避ける回数'],
          ['SHADERS', 'ステップ2：フォルダ、ホットリロード'],
        ] as const
      ).map(([label, note]) => (
        <Panel key={label} label={label} className="is-pending">
          <span className="small dim">{note}</span>
        </Panel>
      ))}
    </div>
  )
}
