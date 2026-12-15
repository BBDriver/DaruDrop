import { describe, expect, it } from 'vitest'
import { buildCue, cueTime, encodePcm, recordFileStem, wavHeader } from '../src/shared/recording'

describe('録音（F-1）', () => {
  it('WAV の頭に大きさと形式が入る', () => {
    const h = new DataView(wavHeader(48000, 2, 24, 1000).buffer)
    expect(String.fromCharCode(h.getUint8(0), h.getUint8(1), h.getUint8(2), h.getUint8(3))).toBe('RIFF')
    expect(h.getUint32(4, true)).toBe(1036)
    expect(h.getUint32(24, true)).toBe(48000)
    expect(h.getUint32(28, true)).toBe(48000 * 6)
    expect(h.getUint16(34, true)).toBe(24)
    expect(h.getUint32(40, true)).toBe(1000)
  })
  it('PCM は左右を交互に並べ、範囲外は丸め、NaN は 0', () => {
    const p16 = encodePcm(new Float32Array([1, NaN]), new Float32Array([-1, 2]), 16)
    const v = new DataView(p16.buffer)
    expect([v.getInt16(0, true), v.getInt16(2, true), v.getInt16(4, true), v.getInt16(6, true)]).toEqual([32767, -32767, 0, 32767])
    const p24 = encodePcm(new Float32Array([-0.5]), new Float32Array([0.5]), 24)
    expect(p24.length).toBe(6)
    const s = (o: number): number => { const x = p24[o] | (p24[o + 1] << 8) | (p24[o + 2] << 16); return x & 0x800000 ? x - 0x1000000 : x }
    expect(s(0)).toBe(-4194303)
    expect(s(3)).toBe(4194304)
  })
  it('ファイル名は日付・時刻・プレイリスト名で、使えない文字は _', () => {
    expect(recordFileStem(new Date(2026, 11, 16, 21, 5), 'Daru: Mix/1')).toBe('DaruDrop_2026-12-16_2105_Daru_ Mix_1')
    expect(recordFileStem(new Date(2026, 0, 2, 3, 4), null)).toBe('DaruDrop_2026-01-02_0304')
  })
  it('.cue は 1 秒 75 フレームで、頭は 0 にそろえる', () => {
    expect(cueTime(61.5)).toBe('01:01:38')
    const cue = buildCue('a.wav', 'set', [
      { sec: 0.2, title: 'One', artist: 'X' },
      { sec: 125, title: 'Two "B"', artist: '' },
    ])
    expect(cue).toContain('FILE "a.wav" WAVE')
    expect(cue).toContain('TRACK 01 AUDIO\r\n    TITLE "One"\r\n    PERFORMER "X"\r\n    INDEX 01 00:00:00')
    expect(cue).toContain(`TITLE "Two 'B'"`)
    expect(cue).toContain('INDEX 01 02:05:00')
  })
  it('曲より前に録音を始めたときは (start) を頭に足す', () => {
    const cue = buildCue('a.wav', 'set', [{ sec: 10, title: 'One', artist: '' }])
    expect(cue).toContain('TRACK 01 AUDIO\r\n    TITLE "(start)"')
    expect(cue).toContain('TRACK 02 AUDIO')
  })
})
