import { describe, expect, it } from 'vitest'
import { DEFAULT_AUTO_VJ, fadeBarsFor, initialVjState, barsUntilInterval, isPhraseHead, onBar, pickShader, rotateHue, shaderCandidates, shiftParams, type VjState } from '../src/shared/autoVj'

const S = DEFAULT_AUTO_VJ
const shaders = [
  { id: 'plasma', tags: ['calm'], energyRange: [0, 0.5] as [number, number], favorite: false, excluded: false },
  { id: 'bars', tags: ['intense'], energyRange: [0.3, 1] as [number, number], favorite: false, excluded: false },
  { id: 'tunnel', tags: ['intense'], energyRange: [0.5, 1] as [number, number], favorite: false, excluded: false },
  { id: 'rings', tags: ['intense'], energyRange: [0.4, 1] as [number, number], favorite: false, excluded: false },
  { id: 'dots', tags: ['minimal'], energyRange: [0.2, 0.8] as [number, number], favorite: false, excluded: false },
]
/** 決まった乱数 */
function seeded(seed = 1) {
  return () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
}

describe('onBar', () => {
  const steady = (st: VjState, n: number, e = 0.6) => {
    let s = st
    const reasons: (string | null)[] = []
    for (let i = 0; i < n; i++) {
      const d = onBar(s, { barEnergy: e, energy: e, mixStarted: false }, S)
      s = d.state
      reasons.push(d.switchReason)
    }
    return { s, reasons }
  }
  it('安定していれば16小節ごと', () => {
    const { reasons } = steady(initialVjState('a'), 48)
    expect(reasons.map((r, i) => (r ? i + 1 : 0)).filter(Boolean)).toEqual([16, 32, 48])
  })
  it('つなぎが始まったらすぐ', () => {
    const { s } = steady(initialVjState('a'), 3)
    expect(onBar(s, { barEnergy: 0.6, energy: 0.6, mixStarted: true }, S).switchReason).toBe('mix')
  })
  it('急に盛り上がったら（4小節経っていれば）切り替える', () => {
    const { s } = steady(initialVjState('a'), 5, 0.5)
    expect(onBar(s, { barEnergy: 0.8, energy: 0.6, mixStarted: false }, S).switchReason).toBe('rise')
    const { s: s2 } = steady(initialVjState('a'), 2, 0.5)
    expect(onBar(s2, { barEnergy: 0.8, energy: 0.6, mixStarted: false }, S).switchReason).toBe(null)
  })
  it('ブレイクでは8小節経っていれば calm を選ぶ', () => {
    const { s } = steady(initialVjState('a'), 9, 0.7)
    const d = onBar(s, { barEnergy: 0.3, energy: 0.6, mixStarted: false }, S)
    expect([d.switchReason, d.preferCalm]).toEqual(['fall', true])
  })
  it('静かな区間は32小節まで延ばし、8小節ごとにパラメータだけ変える', () => {
    const { reasons, s } = steady(initialVjState('a'), 32, 0.1)
    expect(reasons.filter(Boolean)).toEqual(['quiet'])
    expect(reasons.indexOf('quiet')).toBe(31)
    expect(s.barsSince).toBe(0)
    let st = initialVjState('a')
    const shifts: number[] = []
    for (let i = 0; i < 24; i++) {
      const d = onBar(st, { barEnergy: 0.1, energy: 0.1, mixStarted: false }, S)
      st = d.state
      if (d.paramShift) shifts.push(i + 1)
    }
    expect(shifts).toEqual([8, 16, 24])
  })
})

describe('pickShader', () => {
  it('energy の範囲に入り、直近3回を避ける', () => {
    const id = pickShader(shaders, { energy: 0.9, recent: ['bars', 'tunnel'], avoidRecent: 3, preferCalm: false, broken: new Set(), rnd: seeded() })
    expect(id).toBe('rings')
  })
  it('calm を優先し、合うものが無ければゆるめる', () => {
    expect(pickShader(shaders, { energy: 0.2, recent: [], avoidRecent: 3, preferCalm: true, broken: new Set(), rnd: seeded() })).toBe('plasma')
    const id = pickShader(shaders, { energy: 0.2, recent: ['plasma', 'dots'], avoidRecent: 3, preferCalm: true, broken: new Set(), rnd: seeded() })
    expect(['bars', 'tunnel', 'rings']).toContain(id)
  })
  it('ブレイクでは盛り上がりの範囲の外でも calm を選ぶ', () => {
    expect(pickShader(shaders, { energy: 0.7, recent: ['bars'], avoidRecent: 3, preferCalm: true, broken: new Set(), rnd: seeded() })).toBe('plasma')
  })
  it('除外・コンパイルエラーは選ばない', () => {
    const list = shaders.map((s) => ({ ...s, excluded: s.id !== 'dots' && s.id !== 'bars' }))
    expect(pickShader(list, { energy: 0.6, recent: ['dots'], avoidRecent: 3, preferCalm: false, broken: new Set(['bars']), rnd: seeded() })).toBe('dots')
  })
})

describe('フレーズの頭で切り替える（A-2）', () => {
  const run = (start: VjState, bars: number, firstNextBar: number, energy = 0.6, barEnergy = 0.6) => {
    let st = start
    const hits: { bar: number; reason: string }[] = []
    for (let i = 0; i < bars; i++) {
      const d = onBar(st, { barEnergy, energy, mixStarted: false, nextBar: firstNextBar + i }, DEFAULT_AUTO_VJ)
      st = d.state
      if (d.switchReason) hits.push({ bar: firstNextBar + i, reason: d.switchReason })
    }
    return hits
  }
  it('間隔での切り替えは、8の倍数の小節の頭だけ', () => {
    // 3小節目から数え始める（切り替えてから16小節たつのは19小節目の頭 → 次の8の倍数は24）
    const hits = run(initialVjState('a'), 60, 3)
    expect(hits.length).toBeGreaterThan(0)
    for (const h of hits) expect(h.bar % 8).toBe(0)
    expect(hits[0].bar).toBe(24)
  })
  it('静かな区間の切り替えも8の倍数の小節の頭', () => {
    const hits = run(initialVjState('a'), 80, 5, 0.1, 0.1).filter((h) => h.reason === 'quiet')
    expect(hits.length).toBeGreaterThan(0)
    for (const h of hits) expect(h.bar % 8).toBe(0)
  })
  it('つなぎは区切りを待たずにすぐ切り替える', () => {
    const d = onBar(initialVjState('a'), { barEnergy: 0.5, energy: 0.5, mixStarted: true, nextBar: 13 }, DEFAULT_AUTO_VJ)
    expect(d.switchReason).toBe('mix')
  })
  it('盛り上がりは区切りを待たずにすぐ切り替える', () => {
    let st: VjState = { ...initialVjState('a'), barsSince: 6, barEnergies: [0.3, 0.3, 0.3, 0.3, 0.3, 0.3] }
    const d = onBar(st, { barEnergy: 0.6, energy: 0.5, mixStarted: false, nextBar: 17 }, DEFAULT_AUTO_VJ)
    expect(d.switchReason).toBe('rise')
    st = d.state
  })
  it('小節番号が負（1拍目より前）でも区切りを判定できる', () => {
    expect(isPhraseHead(-8)).toBe(true)
    expect(isPhraseHead(-3)).toBe(false)
    expect(isPhraseHead(undefined)).toBe(true)
  })
  it('次の切り替えまでの表示', () => {
    // 16小節の設定、切り替えてから10小節、次の小節は13 → 6回後にはまだ19なので、24 になる11回後
    expect(barsUntilInterval(10, 16, 13)).toBe(11)
    expect(barsUntilInterval(16, 16, 15)).toBe(1)
    expect(barsUntilInterval(10, 16, undefined)).toBe(6)
  })
})

describe('shaderCandidates（画面の「候補」の印）', () => {
  it('pickShader が選ぶものは、いつも候補に入っている', () => {
    for (const energy of [0.1, 0.4, 0.7, 0.95]) {
      const opts = { energy, recent: ['bars'], avoidRecent: 3, preferCalm: false, broken: new Set<string>() }
      const ids = shaderCandidates(shaders, opts).map((s) => s.id)
      for (let i = 0; i < 20; i++) expect(ids).toContain(pickShader(shaders, { ...opts, rnd: seeded(i + 1) }))
    }
  })
  it('範囲に入るものが直近に使ったものだけなら、条件をゆるめた段の全部を返す', () => {
    const ids = shaderCandidates(shaders, { energy: 0.9, recent: ['bars', 'tunnel', 'rings'], avoidRecent: 3, preferCalm: false, broken: new Set() }).map((s) => s.id)
    expect(ids.length).toBeGreaterThan(0)
    expect(ids).not.toContain('bars')
  })
  it('使えるものが無ければ空', () => {
    expect(shaderCandidates(shaders.map((s) => ({ ...s, excluded: true })), { energy: 0.5, recent: [], avoidRecent: 3, preferCalm: false, broken: new Set() })).toEqual([])
  })
})

describe('1時間ぶんのシミュレーション', () => {
  it('切り替えが止まらず、直近3回と同じものを選ばない', () => {
    const rnd = seeded(7)
    let st = initialVjState('bars')
    let gap = 0
    let maxGap = 0
    const picks: string[] = ['bars']
    // 128BPM で1時間 ≒ 1920 小節。3分ごとに曲が変わり、曲の中でブレイクとドロップがある
    for (let bar = 0; bar < 1920; bar++) {
      const inSong = bar % 96
      const e = inSong < 16 ? 0.25 : inSong < 48 ? 0.75 : inSong < 56 ? 0.3 : 0.85
      const d = onBar(st, { barEnergy: e + (rnd() - 0.5) * 0.05, energy: e, mixStarted: inSong === 0 && bar > 0 }, S)
      st = d.state
      gap++
      if (d.switchReason) {
        const id = pickShader(shaders, { energy: e, recent: st.recent, avoidRecent: 3, preferCalm: d.preferCalm, broken: new Set(), rnd })!
        st = { ...st, recent: [id, ...st.recent].slice(0, 8) }
        picks.push(id)
        maxGap = Math.max(maxGap, gap)
        gap = 0
      }
    }
    expect(picks.length).toBeGreaterThan(100)
    expect(maxGap).toBeLessThanOrEqual(32)
    for (let i = 1; i < picks.length; i++) expect(picks[i]).not.toBe(picks[i - 1])
  })
})

describe('映像の切り替えの長さ・パラメータ', () => {
  it('カットは一瞬、フェードはゆっくり', () => {
    expect(fadeBarsFor('mix', 'cut')).toBe(0)
    expect(fadeBarsFor('mix', 'fade')).toBe(2)
    expect(fadeBarsFor('interval', null)).toBe(1)
  })
  it('パラメータを範囲の中で動かし、色相を回す', () => {
    const p = shiftParams(
      [
        { name: 'speed', type: 'float', min: 0, max: 2, default: 1 },
        { name: 'tint', type: 'color', default: [1, 0, 0] },
      ],
      {},
      seeded(3),
    )
    expect(p.speed as number).toBeGreaterThanOrEqual(0)
    expect(p.speed as number).toBeLessThanOrEqual(2)
    expect(p.tint).not.toEqual([1, 0, 0])
    const g = rotateHue([1, 0, 0], 1 / 3)
    expect(g.map((v) => Math.round(v * 100) / 100)).toEqual([0, 1, 0])
  })
})
