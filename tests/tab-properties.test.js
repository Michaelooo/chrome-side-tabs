import fc from 'fast-check'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildTabTree, collectSubtreeIds, flattenTree, provenance } from '../src/lib/provenance'
import { buildCleanupItems, loadGroups, runGrouping } from '../src/lib/tab-tools'
import { MAX_GROUPS } from '../src/lib/ai-client'
import { saveSession } from '../src/lib/session-manager'
import { initTabWatcher } from '../src/background/tab-watcher'

const options = { numRuns: 75, seed: 83421 }
const small = fc.integer({ min: 0, max: 20 })
const mkTab = (id, suffix = id) => ({ id, index: id, windowId: 1, title: 'Story ' + id,
  url: 'https://example.org/' + suffix, lastAccessed: 0, pinned: false, active: false, groupId: -1 })
let local
let live
let listeners
beforeEach(() => {
  local = { config: { ai: { enabled: true, apiKey: 'fixture', baseURL: 'https://test.invalid' } } }
  live = []
  listeners = {}
  const events = Object.fromEntries(['Created','Removed','Activated','Updated','Moved','Attached','Detached']
    .map(name => ['on' + name, { addListener: handler => { listeners[name] = handler } }]))
  vi.stubGlobal('chrome', {
    storage: { local: {
      get: async key => ({[key]: structuredClone(local[key])}),
      set: async values => { Object.assign(local, structuredClone(values)) },
    } },
    tabs: { ...events, query: vi.fn(async () => live), group: vi.fn(async () => 1) },
    tabGroups: { query: async () => [], update: vi.fn(), TAB_GROUP_ID_NONE: -1 },
    action: { setBadgeText: vi.fn() },
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('forests match the incremental edge-acceptance specification, including self loops and missing openers', () => {
  fc.assert(fc.property(fc.array(fc.integer({min: -2, max: 32}), {maxLength: 36}), fc.array(small), (openers, hidden) => {
    const tabs = openers.map((_, id) => mkTab(id))
    const origins = Object.fromEntries(openers.map((openerTabId, id) => [id, { openerTabId }]))
    const roots = buildTabTree(tabs, origins)
    const rows = flattenTree(roots, new Set())
    expect(rows.map(n => n.tab.id).sort((a, b) => a-b)).toEqual(tabs.map(t => t.id))
    const parent = new Map()
    for (const {id} of tabs) {
      const opener = openers[id]
      if (opener < 0 || opener >= tabs.length) continue
      let ancestor = opener
      while (ancestor !== id && parent.has(ancestor)) ancestor = parent.get(ancestor)
      if (ancestor !== id) parent.set(id, opener)
    }
    const hiddenSet = new Set(hidden)
    const visible = new Set(flattenTree(roots, hiddenSet).map(n => n.tab.id))
    for (const node of rows) {
      let id = node.tab.id
      const ancestors = []
      while (parent.has(id)) ancestors.push(id = parent.get(id))
      expect(node.depth).toBe(ancestors.length)
      expect(visible.has(node.tab.id)).toBe(ancestors.every(a => !hiddenSet.has(a)))
      for (const child of node.children) expect(parent.get(child.tab.id)).toBe(node.tab.id)
      const start = rows.indexOf(node)
      const descendants = []
      for (const next of rows.slice(start + 1)) {
        if (next.depth <= node.depth) break
        descendants.push(next.tab.id)
      }
      expect(collectSubtreeIds(node)).toEqual([node.tab.id, ...descendants])
    }
  }), options)
})

it('restores saved groups after ID churn and persists only live members with unique ownership', async () => {
  await fc.assert(fc.asyncProperty(fc.array(small, {minLength: 1, maxLength: 28}), fc.array(fc.array(small)), async (keys, subsets) => {
    live = keys.map((key, i) => mkTab(i + 100, key))
    const stored = subsets.map((subset, i) => ({id: 'g' + i, title: 'G' + i, color: 'blue',
      tabIds: subset, tabUrls: subset.map(k => mkTab(0, k).url)}))
    local.groups = {1: stored}
    const loaded = await loadGroups(1)
    const seen = new Set()
    for (const [i, g] of stored.entries()) {
      const members = live.filter(t => !seen.has(t.id) && subsets[i].includes(keys[t.id - 100]))
      members.forEach(t => seen.add(t.id))
      expect(loaded.find(group => group.id === g.id)?.tabIds ?? []).toEqual(members.map(t => t.id))
    }
    expect(loaded.every(g => g.tabIds.length > 0)).toBe(true)
    expect(await loadGroups(1)).toEqual(loaded)
  }), options)
})

it('saves session layout and ordered group URLs including duplicate pages and missing IDs', async () => {
  await fc.assert(fc.asyncProperty(fc.array(small), fc.array(fc.array(small)), async (keys, sets) => {
    const tabs = keys.map((k,i) => mkTab(i,k))
    local.sessions = []
    const session = await saveSession('test', tabs, sets.map((tabIds,i) => ({title: 'group' + i, tabIds})))
    expect(session.groups.map(g => g.tabUrls)).toEqual(sets.map(ids => ids.flatMap(id => tabs[id] ? [tabs[id].url] : [])))
    expect(local.sessions[0]).toEqual(session)
  }), options)
})

it('applies the grouping cap, ignores cached assignments, understands JSON fences, and budgets reasoning tokens', async () => {
  await fc.assert(fc.asyncProperty(fc.integer({min:2, max:24}), fc.boolean(), fc.constantFrom('', 'json', 'bare'), async (count, forceRefresh, fence) => {
    live = Array.from({length:count}, (_,i) => mkTab(i))
    const cachedTitle = '旧项目'
    local.ai_cache = [{key:'url-assignments', result:[{title:cachedTitle, urls:live.map(t => t.url)}]}]
    const response = {groups:live.map((_,i) => ({title:'任务' + i, color:'blue', indices:[i]}))}
    const ticks = String.fromCharCode(96).repeat(3)
    const json = JSON.stringify(response)
    const content = fence === 'bare' ? json : ticks + fence + '\n' + json + '\n' + ticks
    const fetch = vi.fn(async () => Response.json({choices:[{message:{content}}]}))
    vi.stubGlobal('fetch', fetch)
    const result = await runGrouping(live, 1, {forceRefresh})
    expect(fetch).toHaveBeenCalledTimes(1)
    const body = JSON.parse(fetch.mock.calls[0][1].body)
    expect(body.max_tokens).toBeGreaterThanOrEqual(4096)
    expect(body.messages[0].content.includes(cachedTitle)).toBe(!forceRefresh)
    expect(body.messages[0].content).toContain('项目')
    for (const tab of live) expect(body.messages.at(-1).content).toContain(tab.url)
    expect(result.warning).toBeUndefined()
    expect(result.groups.length).toBeLessThanOrEqual(MAX_GROUPS)
    expect(result.groups.flatMap(g => g.tabIds).sort((a,b) => a-b)).toEqual(live.map(t => t.id))
    expect(await loadGroups(1)).toEqual(result.groups)
  }), options)
})

it('shows all close recommendations and at most five unsure rows, while protecting active, pinned and audible tabs', async () => {
  const kind = fc.constantFrom('close', 'unsure', 'keep')
  await fc.assert(fc.asyncProperty(fc.array(fc.tuple(kind, fc.boolean(), fc.boolean(), fc.boolean()), {maxLength: 35}), async cases => {
    const tabs = cases.map(([,pinned,active,audible],id) => ({...mkTab(id), pinned, active, audible}))
    const items = cases.map(([decision],tabId) => ({tabId, decision, reason:'fixture'}))
    vi.stubGlobal('fetch', async () => Response.json({choices:[{message:{content:JSON.stringify({items})}}]}))
    const result = await buildCleanupItems(tabs)
    const eligible = tabs.filter(t => !(t.active || t.pinned || t.audible)).map(t => items[t.id])
    const expected = [...eligible.filter(x => x.decision === 'close'), ...eligible.filter(x => x.decision === 'unsure').slice(0,5)]
    expect(result.items.map(i => [i.id,i.selected])).toEqual(expected.map(i => [i.tabId, i.decision === 'close']))
  }), options)
})

it('updates the toolbar badge on activation without copying all tab records to session storage', async () => {
  initTabWatcher()
  await fc.assert(fc.asyncProperty(fc.array(fc.tuple(fc.boolean(),fc.boolean()), {maxLength: 50}), async flags => {
    live = flags.map(([pinned, grouped], i) => ({...mkTab(i), pinned, groupId:grouped ? 1 : -1}))
    await listeners.Activated({windowId:1})
    const n = flags.filter(([p,g]) => !p && !g).length
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({text: n >= 8 ? String(n) : ''})
  }), options)
})

it('serializes concurrent create/remove notifications and retains other tabs’ opener metadata', async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.tuple(small, fc.boolean()), {minLength:2, maxLength:35}), async operations => {
    let saved = {}
    chrome.storage.session = {
      get: async () => structuredClone(saved),
      set: async values => { saved = structuredClone(values) },
    }
    chrome.tabs.get = async id => mkTab(id)
    const modeled = new Set()
    const writes = []
    for (const [id, create] of operations) {
      if (create) {
        modeled.add(id)
        writes.push(provenance.record({...mkTab(id), openerTabId:100}))
      } else {
        modeled.delete(id)
        writes.push(provenance.forget(id))
      }
    }
    await Promise.all(writes)
    const actual = await provenance.getAll()
    expect(Object.keys(actual).map(Number)).toEqual([...modeled].sort((a,b) => a-b))
    for (const entry of Object.values(actual)) expect(entry.openerTitle).toBe('Story 100')
  }), options)
})

it('refreshes the badge for pin-only and group-only transitions across the threshold', async () => {
  initTabWatcher()
  await fc.assert(fc.asyncProperty(fc.integer({min:8,max:16}), fc.boolean(), async (count, pin) => {
    live = Array.from({length:count}, (_,i) => mkTab(i))
    await listeners.Activated({windowId:1})
    const changed = pin ? {pinned:true} : {groupId:12}
    Object.assign(live[0], changed)
    chrome.action.setBadgeText.mockClear()
    listeners.Updated(0, changed)
    await Promise.resolve()
    await Promise.resolve()
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({text: count === 8 ? '' : String(count-1)})
  }), options)
})

// Keep failing specifications visible until native-sync and session restoration
// implement them. An unexpected pass should be converted to an ordinary test.
it.fails('native grouping keeps a tab moved out of an obsolete native group', async () => {
  const { applyGroupsToBrowser } = await import('../src/lib/tab-manager')
  const assignment = new Map([[1, 11]])
  live = [{...mkTab(1), groupId:11}]
  chrome.tabGroups.query = async () => [{id:11, title:'Old', color:'blue'}]
  chrome.tabs.group = async ({tabIds}) => { for (const id of tabIds) assignment.set(id, 12); return 12 }
  chrome.tabs.ungroup = async ids => { for (const id of ids) assignment.delete(id) }
  await applyGroupsToBrowser(1, [{title:'New', tabIds:[1], color:'blue', collapsed:false}])
  expect(assignment.get(1)).toBe(12)
})

it.fails('restoring a saved session also restores its saved native groups', async () => {
  const { restoreSession } = await import('../src/lib/session-manager')
  const session = await saveSession('One group', [mkTab(1)], [{title:'News',tabIds:[1],color:'blue'}])
  chrome.windows = { getCurrent: async () => ({id:1}) }
  chrome.tabs.create = vi.fn(async () => ({id:201}))
  await restoreSession(session.id)
  expect(chrome.tabs.create).toHaveBeenCalledOnce()
  expect(chrome.tabs.group).toHaveBeenCalled()
})

it('can display and collect a 15000-level opener chain without exhausting the JS call stack', () => {
  const tabs = Array.from({length:15000}, (_,i) => mkTab(14999-i))
  const origins = Object.fromEntries(tabs.map(({id}) => [id, {openerTabId:id-1}]))
  const [root] = buildTabTree(tabs, origins)
  const ids = collectSubtreeIds(root)
  expect(ids.length).toBe(tabs.length)
  expect(ids.at(-1)).toBe(14999)
})
