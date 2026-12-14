// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import fc from 'fast-check'
import { afterEach, expect, it, vi } from 'vitest'
import { executeActions } from '../src/lib/tab-actions'
import { HOST_ATTR } from '../src/lib/mode'
import ToolsPanel from '../src/orb/ToolsPanel'
import { queryTabsInWindow } from '../src/lib/tab-manager'
import { runGrouping } from '../src/lib/tab-tools'

vi.mock('../src/lib/storage', () => ({ storage: { config: { get: async () => ({ ui: { mode: 'orb', orbTop: 0.5 } }) } } }))
vi.mock('../src/lib/tab-manager', () => ({ queryTabsInWindow: vi.fn(), queryAllTabs: vi.fn() }))
vi.mock('../src/lib/tab-tools', () => ({ loadGroups: async () => [], runGrouping: vi.fn() }))
vi.mock('../src/lib/provenance', () => ({ provenance: { getAll: async () => ({}) } }))
vi.mock('../src/lib/stash', () => ({ stash: { count: async () => 0 } }))
vi.mock('../src/sidepanel/Assistant', () => ({ default: () => null }))

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const tab = { id: 5, windowId: 3, url: 'https://fixture.test', title: 'Fixture' }

it('masks current and legacy hosts only during visible and full-page screenshots (8239499)', async () => {
  vi.useFakeTimers()
  const root = document.documentElement
  const marked = root.appendChild(document.createElement('div'))
  marked.setAttribute(HOST_ATTR, '')
  const legacy = root.appendChild(document.createElement('div'))
  legacy.style.cssText = 'position:fixed; inset:0px; pointer-events:none; z-index:2147483647'
  const ordinary = document.body.appendChild(document.createElement('aside'))
  ordinary.style.display = 'block'
  vi.spyOn(root, 'scrollHeight', 'get').mockReturnValue(2 * window.innerHeight)
  let scrollY = 0
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => scrollY)
  vi.spyOn(window, 'scrollTo').mockImplementation((_x, y) => { scrollY = y })
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() { return { drawImage() {} } }
    async convertToBlob() { return new Blob(['test']) }
  })
  vi.stubGlobal('fetch', async () => ({ blob: async () => new Blob(['test']) }))
  vi.stubGlobal('createImageBitmap', async () => ({ close() {} }))
  vi.stubGlobal('FileReader', class {
    readAsDataURL() { this.result = 'data:image/png;base64,dGVzdA=='; queueMicrotask(() => this.onload()) }
  })
  const displays = fc.constantFrom('', 'grid', 'inline', 'none')
  try {
    await fc.assert(fc.asyncProperty(displays, displays, fc.boolean(), fc.boolean(), async (a, b, fullPage, fails) => {
      marked.style.display = a
      legacy.style.display = b
      scrollY = 13
      const observations = []
      vi.stubGlobal('chrome', {
        tabs: {
          update: vi.fn(),
          captureVisibleTab: async () => {
            observations.push([marked.style.display, legacy.style.display, ordinary.style.display])
            if (fails) throw new Error('mock capture unavailable')
            return 'data:image/png;base64,dGVzdA=='
          },
        },
        windows: { update: async () => {} },
        scripting: { executeScript: async ({ func, args }) => [{ result: func(...args) }] },
      })
      const capture = executeActions([{ action: 'screenshot', tabIds: [tab.id], fullPage }], [tab], vi.fn())
      await vi.runAllTimersAsync()
      const result = await capture
      expect(observations).toHaveLength(fullPage ? 2 : 1)
      expect(observations.every(values => values.join('/') === 'none/none/block')).toBe(true)
      expect([marked.style.display, legacy.style.display]).toEqual([a, b])
      expect(marked.hasAttribute('data-sift-capture-display')).toBe(false)
      expect(scrollY).toBe(13)
      expect(result.shots).toHaveLength(fails ? 0 : 1)
    }), { numRuns: 20, examples: [['', 'grid', true, false], ['grid', '', true, true], ['', '', false, true], ['none', 'inline', false, false]] })
  } finally { marked.remove(); legacy.remove(); ordinary.remove() }
})

const event = () => ({ addListener: vi.fn(), removeListener: vi.fn() })
const storage = () => ({ local: { get: async () => ({}), set: async () => {} }, onChanged: event() })

it('retains the mounted iframe across generated close and reopen sequences (8239499)', async () => {
  const onMessage = event()
  vi.stubGlobal('chrome', {
    runtime: {
      onMessage, getURL: path => 'https://extension.example/' + path,
      sendMessage: vi.fn(async () => ({ windowId: 3, tabId: 5 })),
    },
    storage: storage(),
  })
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  vi.stubGlobal('requestAnimationFrame', fn => { fn(0); return 1 })
  const attach = vi.spyOn(Element.prototype, 'attachShadow')
  await import('../src/content/orb')
  const shadow = attach.mock.results[0].value
  const receive = onMessage.addListener.mock.calls[0][0]
  const switchPanel = origin => receive({ type: 'side-tabs:toggle', origin })
  switchPanel('center')
  await vi.waitFor(() => expect(shadow.querySelector('iframe')).toBeTruthy())
  const frame = shadow.querySelector('iframe')
  const handle = shadow.querySelector('button')
  const src = frame.src
  expect(new URL(src).searchParams.get('windowId')).toBe('3')
  // A disconnect/reconnect of the same iframe also destroys its browsing context.
  const removals = new MutationObserver(() => {})
  removals.observe(shadow, { childList: true })
  try {
    fc.assert(fc.property(fc.array(fc.constantFrom('handle', 'center'), { minLength: 1, maxLength: 14 }), origins => {
      for (const origin of origins) {
        switchPanel(origin)
        expect(handle.hasAttribute('data-open')).toBe(false)
        switchPanel(origin)
        expect(handle.hasAttribute('data-open')).toBe(true)
        expect(shadow.querySelector('iframe')).toBe(frame)
        expect(frame.src).toBe(src)
        expect(removals.takeRecords().some(record => [...record.removedNodes].includes(frame))).toBe(false)
      }
    }), { numRuns: 15 })
  } finally {
    removals.disconnect()
    receive({ type: 'side-tabs:mode', mode: 'sidepanel' })
  }
})

it('opens the real iframe without a ghost layer, passes theme, and waits for ready on first open', async () => {
  vi.resetModules()
  const onMessage = event()
  vi.stubGlobal('chrome', {
    runtime: {
      onMessage, getURL: path => 'https://extension.example/' + path,
      sendMessage: vi.fn(async () => ({ windowId: 3, tabId: 5 })),
    },
    storage: { local: { get: async () => ({ theme: 'light' }), set: async () => {} }, onChanged: event() },
  })
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('requestAnimationFrame', fn => { fn(0); return 1 })
  const attach = vi.spyOn(Element.prototype, 'attachShadow')
  await import('../src/content/orb')
  const shadow = attach.mock.results[0].value
  const receive = onMessage.addListener.mock.calls[0][0]
  try {
    expect(shadow.querySelector('.ghost')).toBeNull()
    receive({ type: 'side-tabs:toggle', origin: 'handle' })
    await vi.waitFor(() => expect(shadow.querySelector('iframe')).toBeTruthy())
    const frame = shadow.querySelector('iframe')
    expect(new URL(frame.src).searchParams.get('theme')).toBe('light')
    // 首帧未就绪前先隐藏预热，避免展示未绘制的白屏
    expect(frame.getAttribute('data-priming')).toBe('1')
    expect(frame.hasAttribute('data-in')).toBe(false)

    window.dispatchEvent(new MessageEvent('message', {
      origin: 'https://extension.example',
      source: frame.contentWindow,
      data: { source: 'side-tabs', type: 'ready' },
    }))
    expect(frame.hasAttribute('data-priming')).toBe(false)
    expect(frame.getAttribute('data-in')).toBe('1')

    // 二次打开不再等待 ready，直接展开真实面板
    receive({ type: 'side-tabs:toggle', origin: 'handle' })
    expect(frame.hasAttribute('data-in')).toBe(false)
    receive({ type: 'side-tabs:toggle', origin: 'handle' })
    expect(frame.hasAttribute('data-priming')).toBe(false)
    expect(frame.getAttribute('data-in')).toBe('1')
  } finally {
    receive({ type: 'side-tabs:mode', mode: 'sidepanel' })
  }
})

it('reveals the iframe after the fallback timeout if ready never arrives', async () => {
  vi.resetModules()
  vi.useFakeTimers()
  const onMessage = event()
  vi.stubGlobal('chrome', {
    runtime: {
      onMessage, getURL: path => 'https://extension.example/' + path,
      sendMessage: vi.fn(async () => ({ windowId: 3, tabId: 5 })),
    },
    storage: storage(),
  })
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('requestAnimationFrame', fn => { fn(0); return 1 })
  const attach = vi.spyOn(Element.prototype, 'attachShadow')
  await import('../src/content/orb')
  await Promise.resolve()
  const shadow = attach.mock.results[0].value
  const receive = onMessage.addListener.mock.calls[0][0]
  try {
    receive({ type: 'side-tabs:toggle', origin: 'handle' })
    await vi.advanceTimersByTimeAsync(10)
    const frame = shadow.querySelector('iframe')
    expect(frame).toBeTruthy()
    expect(frame.getAttribute('data-priming')).toBe('1')
    expect(frame.hasAttribute('data-in')).toBe(false)

    await vi.advanceTimersByTimeAsync(500)
    expect(frame.hasAttribute('data-priming')).toBe(false)
    expect(frame.getAttribute('data-in')).toBe('1')
  } finally {
    receive({ type: 'side-tabs:mode', mode: 'sidepanel' })
  }
})

it('applies initial theme from URL before storage resolves and signals ready after paint', async () => {
  vi.resetModules()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const tabs = Object.fromEntries(['onCreated', 'onRemoved', 'onUpdated', 'onAttached', 'onDetached'].map(name => [name, event()]))
  const never = new Promise(() => {})
  vi.stubGlobal('chrome', {
    tabs,
    storage: { local: { get: () => never, set: async () => {} }, onChanged: event() },
    windows: { getCurrent: async () => ({ id: tab.windowId }) },
  })
  vi.stubGlobal('requestAnimationFrame', fn => { fn(0); return 1 })
  const postMessage = vi.spyOn(window, 'postMessage').mockImplementation(() => {})
  queryTabsInWindow.mockReset().mockResolvedValue([])
  window.history.replaceState({}, '', '/orb.html?theme=light')
  document.documentElement.classList.remove('light')
  const { default: FreshToolsPanel } = await import('../src/orb/ToolsPanel')
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  try {
    await act(async () => root.render(createElement(FreshToolsPanel)))
    expect(document.documentElement.classList.contains('light')).toBe(true)
    expect(postMessage).toHaveBeenCalledWith({ source: 'side-tabs', type: 'ready' }, '*')
  } finally {
    await act(async () => root.unmount())
    host.remove()
    document.documentElement.classList.remove('light')
    window.history.replaceState({}, '', '/')
  }
})

it('loads tabs on embedded first mount and gives grouping feedback without any host message (408fcb9)', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const tabs = Object.fromEntries(['onCreated', 'onRemoved', 'onUpdated', 'onAttached', 'onDetached'].map(name => [name, event()]))
  vi.stubGlobal('chrome', { tabs, storage: storage(), windows: { getCurrent: async () => ({ id: tab.windowId }) } })
  vi.spyOn(window, 'postMessage').mockImplementation(() => {})
  await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 6 }), async count => {
    const rows = Array.from({ length: count }, (_, i) => ({ ...tab, id: i }))
    queryTabsInWindow.mockReset().mockResolvedValue(rows)
    runGrouping.mockReset().mockResolvedValue({ groups: [] })
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    try {
      await act(async () => root.render(createElement(ToolsPanel)))
      expect(queryTabsInWindow).toHaveBeenCalledWith(tab.windowId)
      const button = [...host.querySelectorAll('button')].find(el => el.textContent === 'AI 整理')
      await act(async () => button.click())
      if (count < 2) {
        expect(runGrouping).not.toHaveBeenCalled()
        expect(host.textContent).toContain(count ? '只有 1 个标签' : '标签还没加载完')
      } else {
        expect(runGrouping).toHaveBeenCalledWith(rows, tab.windowId, { forceRefresh: false })
        expect(host.textContent).toContain('已整理成')
      }
    } finally { await act(async () => root.unmount()); host.remove() }
  }), { numRuns: 10, examples: [[0], [1], [2]] })
})

it('publishes matching manual and tag builds, rejecting stale manual SHAs and conflicting tags (a37ae42)', () => {
  const workflow = readFileSync('.github/workflows/release.yml', 'utf8')
  const steps = workflow.split(/^      - name: /m)
  const step = name => steps.find(section => section.startsWith(name + '\n'))
  const verify = step('Verify release commit belongs to main')
  const publish = step('Create or update GitHub Release')
  expect(workflow).toMatch(/workflow_dispatch:/)
  expect(workflow).toMatch(/push:\s*tags:\s*- "\*\.\*\.\*"/)
  expect(publish).not.toMatch(/^        if:/m)
  const commands = section => section.split('        run: |\n')[1].replace(/^          /gm, '')
  // Execute the workflow bodies with only shell builtins and recording command doubles.
  const mocks = [
    'git() {',
    '  case "$1 $2" in',
    '    "fetch origin") return 0 ;;',
    '    "merge-base --is-ancestor") [[ "$ANCESTOR" == yes ]] ;;',
    '    "rev-parse origin/main") echo main ;;',
    '    "rev-parse refs/tags/$VERSION") [[ "$TAG" != missing ]] ;;',
    '    "rev-list -n") echo "$TAG" ;;',
    '    "tag $VERSION"|"push origin") echo "git $*" ;;',
    '    *) return 42 ;;',
    '  esac',
    '}',
    'gh() {',
    '  if [[ "$2" == view ]]; then [[ "$RELEASE" == existing ]]; else echo "gh $*"; fi',
    '}',
  ].join('\n')
  fc.assert(fc.property(fc.constantFrom('workflow_dispatch', 'push'), fc.boolean(), fc.boolean(), fc.constantFrom('missing', 'matching', 'conflict'), fc.boolean(),
    (trigger, head, ancestor, tagState, releaseExists) => {
      const sha = head ? 'main' : 'older'
      const version = '1.2.3'
      const script = [mocks, commands(verify).replaceAll('${{ github.event_name }}', trigger), commands(publish)].join('\n')
      const result = spawnSync('/bin/bash', ['-eu', '-c', script], {
        cwd: tmpdir(), encoding: 'utf8', timeout: 3000,
        env: { PATH: '/nonexistent', GITHUB_SHA: sha, ANCESTOR: ancestor ? 'yes' : 'no', VERSION: version,
          TAG: tagState === 'matching' ? sha : tagState, RELEASE: releaseExists ? 'existing' : 'missing',
          ZIP_PATH: 'extension.zip', NOTES_PATH: 'notes.md' },
      })
      const allowed = ancestor && (trigger === 'push' || head) && tagState !== 'conflict'
      expect(result.status).toBe(allowed ? 0 : 1)
      if (!allowed) {
        expect(result.stdout).not.toMatch(/gh release|git push/)
        return
      }
      expect(result.stdout.includes('git push origin refs/tags/' + version)).toBe(tagState === 'missing')
      expect(result.stdout).toContain('gh release ' + (releaseExists ? 'edit ' : 'create ') + version)
      expect(result.stdout).toContain('gh release upload ' + version + ' extension.zip extension.zip.sha256 --clobber')
    }), { numRuns: 40, examples: [
      ['workflow_dispatch', true, true, 'missing', false], ['push', false, true, 'matching', true],
      ['workflow_dispatch', false, true, 'matching', true], ['push', true, true, 'conflict', false],
    ] })
})
