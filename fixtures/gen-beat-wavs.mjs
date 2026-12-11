// 拍の検出を確かめるテスト曲を作る（1拍目・BPM の正解が分かっている）。
// 使い方: node fixtures/gen-beat-wavs.mjs <出力フォルダ>
// 出力した曲と正解は <出力フォルダ>/answers.json に書く。
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const out = process.argv[2] ?? 'fixtures/.tmp/beats'
mkdirSync(out, { recursive: true })
const SR = 44100

/** 決まった乱数（毎回同じ曲になるように） */
let seed = 1
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1

function writeWav(path, samples) {
  const data = Buffer.alloc(samples.length * 4)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.round(Math.max(-1, Math.min(1, samples[i])) * 30000)
    data.writeInt16LE(s, i * 4)
    data.writeInt16LE(s, i * 4 + 2)
  }
  const fmt = Buffer.alloc(24)
  fmt.write('fmt ', 0, 'ascii')
  fmt.writeUInt32LE(16, 4)
  fmt.writeUInt16LE(1, 8)
  fmt.writeUInt16LE(2, 10)
  fmt.writeUInt32LE(SR, 12)
  fmt.writeUInt32LE(SR * 4, 16)
  fmt.writeUInt16LE(4, 20)
  fmt.writeUInt16LE(16, 22)
  const dh = Buffer.alloc(8)
  dh.write('data', 0, 'ascii')
  dh.writeUInt32LE(data.length, 4)
  const body = Buffer.concat([Buffer.from('WAVE'), fmt, dh, data])
  const rh = Buffer.alloc(8)
  rh.write('RIFF', 0, 'ascii')
  rh.writeUInt32LE(body.length, 4)
  writeFileSync(path, Buffer.concat([rh, body]))
}

/**
 * 4つ打ちの曲。sections: [{ from, bpm, beatsPerBar }]（from は秒。最初の区間の from が最初の1拍目）。
 * キックは毎拍、小節の頭にクラッシュ、裏拍にハイハット、ベースは小節ごとに音が変わる。
 * padUntil まではキックなしでパッドだけ鳴らす（イントロ）。
 */
function song({ seconds, sections, padFreq = 220, padUntil = 0 }) {
  const n = SR * seconds
  const x = new Float32Array(n)
  // パッド（ずっと鳴っている和音）
  for (let i = 0; i < n; i++) {
    const t = i / SR
    x[i] += 0.08 * (Math.sin(2 * Math.PI * padFreq * t) + Math.sin(2 * Math.PI * padFreq * 1.26 * t) + Math.sin(2 * Math.PI * padFreq * 1.5 * t))
  }
  const hits = []
  sections.forEach((s, si) => {
    const end = si + 1 < sections.length ? sections[si + 1].from : seconds
    const p = 60 / s.bpm
    let k = 0
    for (let t = s.from; t < end - 1e-6; t += p, k++) hits.push({ t, p, downbeat: k % s.beatsPerBar === 0, bar: Math.floor(k / s.beatsPerBar) })
  })
  for (const h of hits) {
    if (h.t < padUntil) continue
    const i0 = Math.round(h.t * SR)
    // キック
    for (let j = 0; j < SR * 0.25 && i0 + j < n; j++) {
      const t = j / SR
      x[i0 + j] += 0.7 * Math.sin(2 * Math.PI * (50 + 120 * Math.exp(-t * 30)) * t) * Math.exp(-t * 14)
    }
    // 小節の頭のクラッシュ（高い音のノイズ）
    if (h.downbeat) for (let j = 0; j < SR * 0.6 && i0 + j < n; j++) {
      x[i0 + j] += 0.22 * rnd() * Math.exp((-j / SR) * 6)
    }
    // 裏拍のハイハット
    const ih = Math.round((h.t + h.p / 2) * SR)
    for (let j = 0; j < SR * 0.05 && ih + j < n; j++) x[ih + j] += 0.12 * rnd() * Math.exp((-j / SR) * 80)
    // ベース（小節ごとに音を変える）
    const bf = [55, 55 * 1.335, 55 * 1.5, 55 * 1.19][h.bar % 4]
    for (let j = Math.round(SR * 0.05); j < SR * h.p * 0.9 && i0 + j < n; j++) {
      x[i0 + j] += 0.2 * Math.sin((2 * Math.PI * bf * j) / SR)
    }
  }
  return x
}

const answers = {}
function make(name, opts, answer) {
  writeWav(join(out, name), song(opts))
  answers[name] = answer
}

// 1拍目が 0.37 秒・128BPM
make('a128-offset370.wav', { seconds: 60, sections: [{ from: 0.37, bpm: 128, beatsPerBar: 4 }] }, { bpm: 128, firstDownbeatSec: 0.37 })
// 拍のないイントロ 6 秒のあと 124BPM（拍グリッド自体は 0.5 秒から通っている）
make('b124-intro.wav', { seconds: 60, sections: [{ from: 0.5, bpm: 124, beatsPerBar: 4 }], padUntil: 6 }, { bpm: 124, firstDownbeatSec: 0.5 })
// 小節の頭が2拍目から（アウフタクトで始まる）：曲の頭の拍は 0.2 秒、1拍目は 0.2 + 3拍
make('c120-pickup.wav', { seconds: 50, sections: [{ from: 0.2 - 0.5 * 1, bpm: 120, beatsPerBar: 4 }] }, { bpm: 120, firstDownbeatSec: 0.2 - 0.5 + 2.0 })
// 120BPM → 32 小節目の頭（64 秒）から 140BPM
make('d120to140.wav', { seconds: 100, sections: [{ from: 0, bpm: 120, beatsPerBar: 4 }, { from: 64, bpm: 140, beatsPerBar: 4 }] }, { bpm: 120, firstDownbeatSec: 0, changeAtSec: 64, bpm2: 140 })
writeFileSync(join(out, 'answers.json'), JSON.stringify(answers, null, 2))
console.log('wrote', Object.keys(answers).join(', '), '→', out)
