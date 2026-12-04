// Compare the shipped baseline and working tree on identical opener graphs.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { stripTypeScriptTypes } from 'node:module'
import assert from 'node:assert/strict'

const file = 'src/lib/provenance.ts'
const importSource = source => import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(source)).toString('base64'))
const previous = await importSource(execFileSync('git', ['show', '7977238:' + file], { encoding: 'utf8' }))
const current = await importSource(readFileSync(file, 'utf8'))
for (const count of [100, 1000, 2500]) {
  for (const order of ['parent-first', 'child-first']) {
    const tabs = Array.from({ length: count }, (_, id) => ({ id, index: order === 'parent-first' ? id : count - id - 1 }))
      .sort((a, b) => a.index - b.index)
    const origins = Object.fromEntries(tabs.slice().map(({ id }) => [id, { openerTabId: id - 1 }]))
    const run = module => module.flattenTree(module.buildTabTree(tabs, origins), new Set()).map(n => n.tab.id)
    assert.deepEqual(run(previous), run(current))
    const samples = [[], []]
    for (let i = 0; i < 15; i++) {
      for (const index of (i % 2 ? [1, 0] : [0, 1])) {
        const start = performance.now()
        run([previous, current][index])
        if (i >= 4) samples[index].push(performance.now() - start)
      }
    }
    const [before, after] = samples.map(times => times.sort((a, b) => a - b)[5])
    console.log(count, order, before.toFixed(3), after.toFixed(3), (before / after).toFixed(2) + 'x')
  }
}
