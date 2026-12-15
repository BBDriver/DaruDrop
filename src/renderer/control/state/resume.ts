// 続きから再開（F-2）。鳴らしている間は数秒ごとに位置をデータフォルダの resume.json に覚え、
// 起動したら、止めた状態でその曲・位置を用意する（▶ でそこから。いきなり音は出さない）
import { parseResume, resolveResume, type ResumePoint } from '@shared/resume'
import { player, tempoInPlaylist, usePlayer } from './player'
import { useLibrary } from './library'

let lastSaved = ''

function save(): void {
  const s = usePlayer.getState()
  if (s.status !== 'playing' || !s.playlistId || !s.currentTrackId) return
  const pos = player.getPosition().position
  const tempo = player.tempoOf(s.currentTrackId)
  const p: ResumePoint = { playlistId: s.playlistId, trackId: s.currentTrackId, sec: pos * tempo, savedAt: Date.now() }
  const json = JSON.stringify({ ...p, savedAt: 0 })
  if (json === lastSaved) return
  lastSaved = json
  window.daru.saveResume(JSON.stringify(p))
}

let started = false
export function startResume(): void {
  if (started) return
  started = true
  window.setInterval(save, 3000)
  window.addEventListener('beforeunload', save)
  const saved = window.daru.getResume()
  const tryCue = async (): Promise<boolean> => {
    const L = useLibrary.getState()
    if (!L.loaded) return false
    const p = parseResume(await saved)
    if (!p) return true
    const pl = L.playlists.find((x) => x.id === p.playlistId)
    const r = resolveResume(p, pl?.trackIds ?? null, (id) => (L.tracks[id]?.durationMs ?? 0) / 1000)
    if (!pl || !r) return true
    player.cue(pl.id, pl.trackIds, pl.shuffle ?? false, r.trackId, r.sec / tempoInPlaylist(pl.id, r.trackId))
    return true
  }
  void tryCue().then((ok) => {
    if (ok) return
    const off = useLibrary.subscribe((s) => {
      if (s.loaded) {
        off()
        void tryCue()
      }
    })
  })
}
