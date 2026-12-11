import { create } from 'zustand'
import { Player, type PlayerState } from '../../audio/Player'
import { resolveTransition, useLibrary } from './library'

/** アプリ全体で1つの再生エンジン */
export const player = new Player()

export const usePlayer = create<PlayerState>(() => player.getState())
player.subscribe((s) => usePlayer.setState(s, true))

// デコードで分かった長さを曲データに書き戻す（タグに長さが無かった曲など）
player.onDecoded = (trackId, durationSec) => {
  const t = useLibrary.getState().tracks[trackId]
  const ms = Math.round(durationSec * 1000)
  if (t && Math.abs(t.durationMs - ms) > 500) void window.daru.updateTrack(trackId, { durationMs: ms })
}

// 曲の組ごとのつなぎ方（保存した設定か、SETTINGS の既定）
player.resolveTransition = (fromId, toId) => resolveTransition(fromId, toId)

// つなぎの設定や既定が変わったら、まだ始まっていないつなぎを立て直す
useLibrary.subscribe((s, prev) => {
  if (
    s.transitions !== prev.transitions ||
    s.settings.mixDefaultPreset !== prev.settings.mixDefaultPreset ||
    s.settings.mixDefaultBars !== prev.settings.mixDefaultBars
  ) {
    player.replanMix()
  }
})

// 再生中のプレイリストが編集されたら、再生順に反映する
useLibrary.subscribe((s, prev) => {
  if (s.playlists === prev.playlists) return
  const playingId = usePlayer.getState().playlistId
  if (!playingId) return
  const p = s.playlists.find((x) => x.id === playingId)
  if (p) player.updatePlaylist(p.id, p.trackIds, p.shuffle)
})

// 設定の音量・出力デバイス・リピートを反映する
let appliedDevice: string | null = null
useLibrary.subscribe((s, prev) => {
  if (s.settings === prev.settings && appliedDevice !== null) return
  player.setVolume(s.settings.masterVolume)
  player.setRepeat(s.settings.repeat)
  if (appliedDevice !== s.settings.audioOutputDeviceId) {
    appliedDevice = s.settings.audioOutputDeviceId
    player.setOutputDevice(appliedDevice).catch((e) => {
      console.warn('[player] 出力デバイスを切り替えられませんでした', e)
    })
  }
})

// DevTools のコンソールから状態を覗くための入口（動作確認用）
;(window as unknown as Record<string, unknown>).__daruDebug = { player, usePlayer, useLibrary }

/** プレイリストを頭から（または指定の曲から）再生する */
export function playPlaylist(playlistId: string, startTrackId?: string): void {
  const p = useLibrary.getState().playlists.find((x) => x.id === playlistId)
  if (!p || p.trackIds.length === 0) return
  void player.playPlaylist(p.id, p.trackIds, p.shuffle, startTrackId)
}

/** 再生ボタン：一時停止中なら再開、何も積んでいなければ開いているプレイリストを再生 */
export function playOrResume(): void {
  const st = usePlayer.getState().status
  if (st === 'playing') {
    void player.pause()
    return
  }
  void player.play().then((ok) => {
    if (ok) return
    const lib = useLibrary.getState()
    const id =
      lib.view.kind === 'playlist' ? lib.view.id : (lib.settings.lastPlaylistId ?? lib.playlists[0]?.id)
    if (id) playPlaylist(id)
  })
}

/** シャッフルの切り替え：再生中のプレイリストの設定として保存する */
export function toggleShuffle(): void {
  const { playlistId, shuffle } = usePlayer.getState()
  if (playlistId) useLibrary.getState().setPlaylistShuffle(playlistId, !shuffle)
}
