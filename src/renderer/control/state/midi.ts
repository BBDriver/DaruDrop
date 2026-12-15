// MIDI コントローラー（F-5）：つないだ機器のノート・CC を読み、割り当てた操作を呼ぶ。
// Chromium の Web MIDI を使う（追加のパッケージは要らない）。機器を抜き差ししても読み直す
import { create } from 'zustand'
import { findBinding, learnBinding, parseMidi, type MidiActionId, type MidiEvent } from '@shared/midi'
import type { FxKind } from '@shared/layers'
import { player, usePlayer } from './player'
import { tap } from './beatEdit'
import { toggleAutoVj, useAutoVj } from './autoVj'
import { fxDown, fxUp } from './layers'
import { useLibrary } from './library'
import { useShaders } from './shaders'

interface MidiState {
  /** Web MIDI が使えるか（null はまだ確かめていない） */
  available: boolean | null
  /** つながっている入力の名前 */
  inputs: string[]
  /** LEARN 中の操作 */
  learning: MidiActionId | null
  /** 最後に来たメッセージ（設定の画面に出す） */
  last: MidiEvent | null
}

export const useMidi = create<MidiState>(() => ({ available: null, inputs: [], learning: null, last: null }))

export function startLearn(action: MidiActionId | null): void {
  useMidi.setState({ learning: action })
}

export function clearBinding(action: MidiActionId): void {
  const lib = useLibrary.getState()
  lib.updateSettings({ midi: lib.settings.midi.filter((b) => b.action !== action) })
}

let access: MIDIAccess | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null

/** 起動時に一度だけ呼ぶ */
export async function startMidi(): Promise<void> {
  if (access || !('requestMIDIAccess' in navigator)) {
    if (!access) useMidi.setState({ available: false })
    return
  }
  try {
    access = await navigator.requestMIDIAccess({ sysex: false })
  } catch (e) {
    console.warn('[midi] MIDI を使えません', e)
    useMidi.setState({ available: false })
    return
  }
  const attach = (): void => {
    const names: string[] = []
    access!.inputs.forEach((input) => {
      input.onmidimessage = (m) => {
        if (m.data) handleMidiData(m.data)
      }
      names.push(input.name || input.id)
    })
    useMidi.setState({ available: true, inputs: names })
  }
  access.onstatechange = attach
  attach()
}

/** 来た MIDI のバイト列を処理する（確認用に外からも呼べる） */
export function handleMidiData(data: ArrayLike<number>): void {
  const ev = parseMidi(data)
  if (!ev) return
  useMidi.setState({ last: ev })
  const learning = useMidi.getState().learning
  const lib = useLibrary.getState()
  if (learning) {
    // パッドは押したときだけ覚える（離したときのノートオフで覚え直さない）
    if (ev.type === 'note' && ev.value === 0) return
    lib.updateSettings({ midi: learnBinding(lib.settings.midi, learning, ev) })
    useMidi.setState({ learning: null })
    return
  }
  const b = findBinding(lib.settings.midi, ev)
  if (b) run(b.action, ev)
}

/** 押した（パッドを押した・CC が半分を超えた）か */
const pressed = (ev: MidiEvent): boolean => ev.value > 0.5
const prevCc = new Map<string, number>()

function run(action: MidiActionId, ev: MidiEvent): void {
  // つまみをパッドに割り当てたときも動くように、CC は「半分を超えた瞬間」を押したとみなす
  const key = `${ev.channel}:${ev.number}`
  const before = prevCc.get(key) ?? 0
  if (ev.type === 'cc') prevCc.set(key, ev.value)
  const down = ev.type === 'note' ? ev.value > 0 : pressed(ev) && before <= 0.5
  const up = ev.type === 'note' ? ev.value === 0 : !pressed(ev) && before > 0.5
  if (action.startsWith('fx:')) {
    const kind = action.slice(3) as FxKind
    if (down) fxDown(kind)
    else if (up) fxUp(kind)
    return
  }
  switch (action) {
    case 'hold':
      if (down || up) useAutoVj.setState({ hold: down })
      return
    case 'volume': {
      const v = Math.round(ev.value * 100) / 100
      player.setVolume(v)
      useLibrary.setState((s) => ({ settings: { ...s.settings, masterVolume: v } }))
      // つまみは細かく何度も来るので、保存はまとめて
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = setTimeout(() => void window.daru.saveSettings({ masterVolume: useLibrary.getState().settings.masterVolume }), 400)
      return
    }
    case 'hue':
      useShaders.setState((s) => ({ look: { ...s.look, hue: ev.value } }))
      return
    case 'speed':
      // 0〜1 を 0.25〜2 倍に
      useShaders.setState((s) => ({ look: { ...s.look, speed: Math.round((0.25 + 1.75 * ev.value) * 100) / 100 } }))
      return
  }
  if (!down) return
  switch (action) {
    case 'mixNow':
      void player.mixNow()
      return
    case 'playPause':
      if (usePlayer.getState().status === 'playing') void player.pause()
      else void player.play()
      return
    case 'nextTrack':
      void player.next()
      return
    case 'nextShader':
      useShaders.getState().step(1)
      return
    case 'prevShader':
      useShaders.getState().step(-1)
      return
    case 'autoVj':
      toggleAutoVj()
      return
    case 'tap':
      tap()
      return
  }
}
