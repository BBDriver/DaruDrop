import { describe, expect, it } from 'vitest'
import { fixTagEncoding, isAudioFile } from '../src/main/library/scanner'

describe('fixTagEncoding', () => {
  it('Latin-1として読まれたUTF-8を直す', () => {
    const garbled = Buffer.from('セカンド', 'utf8').toString('latin1')
    expect(fixTagEncoding(garbled)).toBe('セカンド')
  })

  it('Latin-1として読まれたShift_JISを直す', () => {
    // 「テスト」のShift_JIS
    const sjis = Buffer.from([0x83, 0x65, 0x83, 0x58, 0x83, 0x67])
    expect(fixTagEncoding(sjis.toString('latin1'))).toBe('テスト')
  })

  it('正しい文字列はそのまま', () => {
    expect(fixTagEncoding('First Tone')).toBe('First Tone')
    expect(fixTagEncoding('日本語のタイトル')).toBe('日本語のタイトル')
    expect(fixTagEncoding('Café')).toBe('Café')
  })
})

describe('isAudioFile', () => {
  it('対応拡張子だけを拾う', () => {
    expect(isAudioFile('a.MP3')).toBe(true)
    expect(isAudioFile('b.flac')).toBe(true)
    expect(isAudioFile('c.m4a')).toBe(true)
    expect(isAudioFile('d.txt')).toBe(false)
    expect(isAudioFile('e.jpg')).toBe(false)
  })
})
