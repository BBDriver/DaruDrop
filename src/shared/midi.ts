// MIDI コントローラー（F-5）：割り当てのデータの形と、MIDI のメッセージの読み方（純粋な計算）

/** MIDI で動かせる操作。press はパッド（押したとき・離したとき）、knob はつまみ（0〜1） */
export const MIDI_ACTIONS = [
  { id: 'mixNow', label: 'MIX NOW', kind: 'press' },
  { id: 'playPause', label: '再生・一時停止', kind: 'press' },
  { id: 'nextTrack', label: '次の曲', kind: 'press' },
  { id: 'hold', label: 'HOLD（押している間）', kind: 'press' },
  { id: 'nextShader', label: '次のシェーダー', kind: 'press' },
  { id: 'prevShader', label: '前のシェーダー', kind: 'press' },
  { id: 'autoVj', label: 'オートVJ ON・OFF', kind: 'press' },
  { id: 'tap', label: 'TAP', kind: 'press' },
  { id: 'fx:flash', label: 'FX：FLASH', kind: 'press' },
  { id: 'fx:rgb', label: 'FX：RGB', kind: 'press' },
  { id: 'fx:glitch', label: 'FX：GLITCH', kind: 'press' },
  { id: 'fx:invert', label: 'FX：INVERT', kind: 'press' },
  { id: 'fx:strobe', label: 'FX：STROBE', kind: 'press' },
  { id: 'volume', label: 'マスターの音量', kind: 'knob' },
  { id: 'hue', label: '映像の色', kind: 'knob' },
  { id: 'speed', label: '映像の速さ', kind: 'knob' },
] as const

export type MidiActionId = (typeof MIDI_ACTIONS)[number]['id']

/** 割り当て：どのチャンネルの、どのノート（パッド）か CC（つまみ）か */
export interface MidiBinding {
  action: MidiActionId
  type: 'note' | 'cc'
  /** 0〜15 */
  channel: number
  /** ノート番号か CC 番号（0〜127） */
  number: number
}

/** 読んだメッセージ。value は 0〜1（ノートオフは 0） */
export interface MidiEvent {
  type: 'note' | 'cc'
  channel: number
  number: number
  value: number
}

/** MIDI のバイト列を読む。ノート・CC 以外（クロックなど）は null */
export function parseMidi(data: ArrayLike<number>): MidiEvent | null {
  if (data.length < 3) return null
  const status = data[0] & 0xf0
  const channel = data[0] & 0x0f
  const number = data[1] & 0x7f
  const v = (data[2] & 0x7f) / 127
  if (status === 0x90) return { type: 'note', channel, number, value: v }
  if (status === 0x80) return { type: 'note', channel, number, value: 0 }
  if (status === 0xb0) return { type: 'cc', channel, number, value: v }
  return null
}

/** そのメッセージに割り当てた操作（無ければ null） */
export function findBinding(bindings: MidiBinding[], ev: MidiEvent): MidiBinding | null {
  return bindings.find((b) => b.type === ev.type && b.channel === ev.channel && b.number === ev.number) ?? null
}

/** LEARN：その操作をこのメッセージに割り当てる。同じメッセージにほかの操作が付いていたら外す */
export function learnBinding(bindings: MidiBinding[], action: MidiActionId, ev: MidiEvent): MidiBinding[] {
  const rest = bindings.filter((b) => b.action !== action && !(b.type === ev.type && b.channel === ev.channel && b.number === ev.number))
  return [...rest, { action, type: ev.type, channel: ev.channel, number: ev.number }]
}

/** 割り当ての表示（例：CH1 NOTE 36） */
export function bindingLabel(b: MidiBinding): string {
  return `CH${b.channel + 1} ${b.type === 'cc' ? 'CC' : 'NOTE'} ${b.number}`
}

/** 保存されていた割り当てを読む（壊れたものは捨てる） */
export function sanitizeMidiBindings(v: unknown): MidiBinding[] {
  if (!Array.isArray(v)) return []
  const ids = new Set<string>(MIDI_ACTIONS.map((a) => a.id))
  const out: MidiBinding[] = []
  for (const r of v) {
    if (!r || typeof r !== 'object') continue
    const o = r as Record<string, unknown>
    if (typeof o.action !== 'string' || !ids.has(o.action)) continue
    if (o.type !== 'note' && o.type !== 'cc') continue
    const ch = Number(o.channel)
    const n = Number(o.number)
    if (!Number.isInteger(ch) || ch < 0 || ch > 15 || !Number.isInteger(n) || n < 0 || n > 127) continue
    if (out.some((b) => b.action === o.action)) continue
    out.push({ action: o.action as MidiActionId, type: o.type, channel: ch, number: n })
  }
  return out
}
