import type { AppTab } from '../types/entities'

// 一个标签的来源记录。openerTitle/openerUrl 在创建那一刻就快照下来，
// 这样即使来源标签后来被关掉，仍然能告诉用户"这是从哪儿点开的"。
export interface TabOrigin {
  tabId: number
  openerTabId?: number
  openerTitle?: string
  openerUrl?: string
  createdAt: number
}

const KEY = 'tab_origins'

// 存在 chrome.storage.session：生命周期和 tabId 一致，浏览器重启后一起失效，
// 不会留下指向已失效 id 的脏数据。
async function readAll(): Promise<Record<number, TabOrigin>> {
  const result = await chrome.storage.session.get(KEY)
  return (result[KEY] as Record<number, TabOrigin>) ?? {}
}

// The background service worker owns all writes to this session key.
// Queue mutations in event order, including lookups that can finish out of order.
let pendingWrite = Promise.resolve()
function updateOrigins(mutate: (map: Record<number, TabOrigin>) => Promise<void> | void) {
  const write = pendingWrite.then(async () => {
    const map = await readAll()
    await mutate(map)
    await chrome.storage.session.set({ [KEY]: map })
  })
  pendingWrite = write.catch(() => {})
  return write
}

export const provenance = {
  getAll: readAll,

  async record(tab: chrome.tabs.Tab): Promise<void> {
    const tabId = tab.id
    if (tabId == null) return
    const entry: TabOrigin = { tabId, createdAt: Date.now() }
    await updateOrigins(async map => {
      if (tab.openerTabId != null) {
        entry.openerTabId = tab.openerTabId
        try {
          const opener = await chrome.tabs.get(tab.openerTabId)
          entry.openerTitle = opener.title
          entry.openerUrl = opener.url
        } catch { /* Keep the opener ID when its tab has already closed. */ }
      }
      map[tabId] = entry
    })
  },

  forget(tabId: number): Promise<void> {
    return updateOrigins(map => { delete map[tabId] })
  },
}

export interface TabNode {
  tab: AppTab
  depth: number
  origin?: TabOrigin
  children: TabNode[]
}

/**
 * 按 openerTabId 把标签串成树。
 * - 来源标签已关闭的，自己升为根节点（但仍保留 origin 里的来源标题）
 * - 有环时按先到先得断开，避免死循环
 */
export function buildTabTree(tabs: AppTab[], origins: Record<number, TabOrigin>): TabNode[] {
  const nodes = new Map<number, TabNode>()
  for (const tab of tabs) {
    nodes.set(tab.id, { tab, depth: 0, origin: origins[tab.id], children: [] })
  }

  const roots: TabNode[] = []
  // Each node still lacks its own parent when visited. Adding its edge closes
  // a cycle exactly when the proposed parent is already in its component.
  const representatives = new Map<TabNode, TabNode>()
  function rootOf(node: TabNode): TabNode {
    let parent = representatives.get(node)
    while (parent) {
      const next = representatives.get(parent) ?? parent
      representatives.set(node, next)
      node = next
      parent = representatives.get(node)
    }
    return node
  }

  for (const node of nodes.values()) {
    const opener = node.origin?.openerTabId
    const parent = opener == null ? undefined : nodes.get(opener)
    const root = parent && rootOf(parent)
    if (parent && root && root !== node) {
      parent.children.push(node)
      representatives.set(node, root)
    } else {
      roots.push(node)
    }
  }

  roots.sort((a, b) => a.tab.index - b.tab.index)
  const queue = [...roots]
  for (const node of queue) {
    if (node.children.length > 1) node.children.sort((a, b) => a.tab.index - b.tab.index)
    for (const child of node.children) {
      child.depth = node.depth + 1
      queue.push(child)
    }
  }
  return roots
}

export function flattenTree(roots: TabNode[], collapsed: Set<number>): TabNode[] {
  const out: TabNode[] = []
  const stack = [...roots].reverse()
  while (stack.length) {
    const node = stack.pop()!
    out.push(node)
    if (collapsed.has(node.tab.id)) continue
    for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i])
  }
  return out
}

export function collectSubtreeIds(node: TabNode): number[] {
  return flattenTree([node], new Set()).map(child => child.tab.id)
}
