import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseShaderMeta, ShaderLibrary, shaderIdFromFile } from '../src/main/shaders/shaderLibrary'
import type { ShaderInfo } from '../src/shared/shader'

describe('parseShaderMeta', () => {
  it('型の合う項目だけを読む', () => {
    const m = parseShaderMeta(
      JSON.stringify({ name: 'A', tags: ['calm', 3], energyRange: [0.9, 0.2], favorite: 'yes' }),
    )
    expect(m).toEqual({ name: 'A', tags: ['calm'], energyRange: [0.2, 0.9] })
  })
})

describe('shaderIdFromFile', () => {
  it('拡張子を除いて小文字にする', () => {
    expect(shaderIdFromFile('Pulse-Rings.FRAG')).toBe('pulse-rings')
  })
})

describe('ShaderLibrary', () => {
  let dir = ''
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  it('シェーダーと同名JSONを組にして読み、お気に入りを書き戻す', async () => {
    dir = mkdtempSync(join(tmpdir(), 'daru-shaders-'))
    writeFileSync(join(dir, 'b.frag'), 'void main(){fragColor=vec4(1);}')
    writeFileSync(join(dir, 'b.json'), JSON.stringify({ name: 'Bee', tags: ['intense'] }))
    writeFileSync(join(dir, 'a.glsl'), 'void main(){fragColor=vec4(0);}')
    writeFileSync(join(dir, 'broken.frag'), 'void main(){}')
    writeFileSync(join(dir, 'broken.json'), '{ not json')
    writeFileSync(join(dir, 'notes.txt'), 'ignored')

    const changes: ShaderInfo[][] = []
    const lib = new ShaderLibrary((l) => changes.push(l))
    await lib.open(dir, false)

    const list = lib.list()
    expect(list.map((s) => s.id)).toEqual(['a', 'b', 'broken'])
    expect(list[1]).toMatchObject({ name: 'Bee', tags: ['intense'], energyRange: [0, 1], favorite: false })
    expect(list[2].metaError).toContain('broken.json')
    expect(changes.length).toBe(1)

    await lib.updateMeta('b', { favorite: true })
    expect(lib.list()[1].favorite).toBe(true)
    // 既存の項目は残る
    expect(JSON.parse(await readFile(join(dir, 'b.json'), 'utf8'))).toEqual({
      name: 'Bee',
      tags: ['intense'],
      favorite: true,
    })
    lib.dispose()
  })
})
