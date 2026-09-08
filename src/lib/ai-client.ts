import type { AppConfig, GroupColor } from '../types/entities'
import type { AIGroupResponse } from '../types/ai'
import { sha1Hex } from './hash'
import { storage } from './storage'

const COLOR_POOL: GroupColor[] = ['blue', 'green', 'purple', 'orange', 'cyan', 'pink', 'yellow', 'red']

/** 一个窗口最终最多留几组。prompt 里的上限只管单次 AI 调用，这个管全局 */
export const MAX_GROUPS = 8

export interface GroupingPromptOptions {
  /** 本次 AI 调用允许新建的组数上限 */
  maxGroups?: number
  /** 规则和缓存已经定下来的组名，让 AI 优先复用而不是造同义新组 */
  existingTitles?: string[]
}

export function buildGroupingPrompt(opts: GroupingPromptOptions = {}): string {
  const maxGroups = opts.maxGroups ?? MAX_GROUPS
  const existing = opts.existingTitles?.length ? opts.existingTitles.join('、') : '（暂无）'

  return `你是浏览器标签分组助手。用户会给你一组打开的浏览器标签（编号+标题+URL），请按「用户正在做的哪件事」把它们分组。

分组维度（唯一标准，不要用别的）：
1. 优先按项目/需求分组。服务于同一个业务项目的标签放一组，不管它们来自哪个网站。
   例：需求文档 + 对应的后台页面 + 相关测试工具 + 代码仓库 → 同一组
2. 只有当一个标签不服务于任何具体项目时，才按平台归属放入通用组。
3. 禁止按域名分组。禁止按内容类型（文档/后台/监控）分组。

约束：
1. 最多 ${maxGroups} 组
2. 已有分组：${existing}。优先把标签放进已有组，不要新建语义重复的组
3. 每组至少 2 个标签；孤立标签并入最接近的组
4. 必须覆盖全部编号，每个编号只出现一次
5. 组标题用中文 2-6 字，直接用项目/需求的名字
6. 从 [blue, red, yellow, green, pink, purple, cyan, orange] 中选颜色
7. 严格输出 JSON，不要输出任何其他内容

输出格式：
{ "groups": [{ "title": string, "color": string, "indices": number[] }] }`
}

export function buildApiUrl(baseURL: string): string {
  let url = baseURL.trim().replace(/\/+$/, '')
  // If user provided baseURL without path, append /v1
  // If user already has a path like /v1, just append /chat/completions
  if (!url.includes('/v1') && !url.includes('/v2') && !url.includes('/chat')) {
    url += '/v1'
  }
  if (!url.endsWith('/chat/completions')) {
    url += '/chat/completions'
  }
  return url
}

export async function groupTabsWithAI(
  tabs: Array<{ index: number; title: string; url: string }>,
  config: AppConfig,
  forceRefresh = false,
  promptOpts: GroupingPromptOptions = {},
): Promise<{ data: AIGroupResponse | null; error?: string }> {
  const cacheKey = await sha1Hex(tabs.map(t => t.url).sort().join('\n'))

  // Check cache first
  if (!forceRefresh) {
    const cached = await storage.aiCache.get(cacheKey)
    if (cached) {
      console.log('[Sift] AI cache hit for key:', cacheKey.slice(0, 8))
      return { data: mapCachedResult(cached.result, tabs) }
    }
  }

  if (!config.ai.enabled || !config.ai.apiKey || !config.ai.baseURL) {
    console.warn('[Sift] AI not configured:', { enabled: config.ai.enabled, hasKey: !!config.ai.apiKey, hasURL: !!config.ai.baseURL })
    return { data: null, error: 'AI 未配置，请先在设置页填写 API 信息' }
  }

  const apiUrl = buildApiUrl(config.ai.baseURL)
  const userContent = tabs.map(t => `[${t.index}] ${t.title} | ${t.url}`).join('\n')

  console.log('[Sift] Calling AI:', apiUrl, 'with', tabs.length, 'tabs')

  try {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 30000) // 30s timeout

    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.ai.apiKey}`,
      },
      body: JSON.stringify({
        model: config.ai.model || 'deepseek-chat',
        messages: [
          { role: 'system', content: buildGroupingPrompt(promptOpts) },
          ...(config.ai.customPrompt?.trim() ? [{ role: 'system', content: config.ai.customPrompt.trim() }] : []),
          { role: 'user', content: userContent },
        ],
        temperature: 0.2,
        // 思考类模型（如 deepseek-v4-flash）的思考过程也计入 max_tokens，
        // 给太小会导致正文被截断为空
        max_tokens: 4096,
      }),
      signal: controller.signal,
    })

    clearTimeout(timeout)

    if (!response.ok) {
      const errText = await response.text()
      console.error('[Sift] AI request failed:', response.status, errText)
      return { data: null, error: `API 返回 ${response.status}: ${errText.slice(0, 100)}` }
    }

    const data = await response.json()
    const content = data.choices?.[0]?.message?.content
    if (!content) {
      console.error('[Sift] AI returned empty content:', JSON.stringify(data).slice(0, 200))
      return { data: null, error: 'AI 返回空内容' }
    }

    console.log('[Sift] AI response:', content.slice(0, 200))

    // 模型可能用 ```json 围栏包裹输出，先剥掉围栏再解析（同 classifyTabsForCleanup）
    const parsed = parseJsonContent(content) as AIGroupResponse

    // Cache the result
    await storage.aiCache.put({
      key: cacheKey,
      result: parsed.groups.map(g => ({
        title: g.title,
        color: g.color,
        urls: g.indices.map(i => tabs[i]?.url).filter(Boolean) as string[],
      })),
      model: config.ai.model,
      createdAt: Date.now(),
    })

    return { data: parsed }
  } catch (err) {
    if ((err as Error).name === 'AbortError') {
      console.error('[Sift] AI request timed out (30s)')
      return { data: null, error: 'AI 请求超时 (30s)' }
    } else {
      console.error('[Sift] AI grouping error:', err)
      if (err instanceof SyntaxError) return { data: null, error: `AI 返回格式异常: ${(err as Error).message}` }
      return { data: null, error: `网络错误: ${(err as Error).message}` }
    }
  }
}

export interface CleanupCandidateInput {
  id: number
  title: string
  url: string
  reasons: string[]
  idleMinutes: number
}

export interface CleanupDecision {
  tabId: number
  decision: 'close' | 'keep' | 'unsure'
  reason: string
}

function parseJsonContent(content: string): unknown {
  const trimmed = content.trim()
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/)
  return JSON.parse(fenced ? fenced[1] : trimmed)
}

export async function classifyTabsForCleanup(
  candidates: CleanupCandidateInput[],
  config: AppConfig,
): Promise<{ data: CleanupDecision[] | null; error?: string }> {
  if (!config.ai.enabled || !config.ai.apiKey || !config.ai.baseURL) {
    return { data: null, error: 'AI 未配置，请先在设置页填写 API 信息' }
  }

  const maxCandidates = 40
  const limitedCandidates = candidates.slice(0, maxCandidates)
  const apiUrl = buildApiUrl(config.ai.baseURL)
  const userContent = limitedCandidates.map(c => [
    `id: ${c.id}`,
    `title: ${c.title}`,
    `url: ${c.url}`,
    `idleMinutes: ${c.idleMinutes}`,
    `reasons: ${c.reasons.join(', ')}`,
  ].join('\n')).join('\n\n')

  try {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 30000)

    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.ai.apiKey}`,
      },
      body: JSON.stringify({
        model: config.ai.model || 'deepseek-chat',
        messages: [
          {
            role: 'system',
            content: `你是浏览器标签清理助手。你会收到一批候选标签及候选原因，请判断每个标签是否适合关闭。\n\n规则：\n1. 只有重复页面、空白新标签页、明显无继续阅读价值且长时间未访问的页面，才建议 close。\n2. 文档、工作台、代码、邮件、聊天、正在进行的任务页面，倾向 keep。\n3. 不确定就输出 unsure，不要冒险建议关闭。\n4. 为了避免输出过长，只输出 decision 为 close 或 unsure 的标签；建议保留的标签不要输出。\n5. 严格输出 JSON，不要输出 Markdown 代码块或其他内容。\n\n输出示例：\n{"items":[{"tabId":123,"decision":"close","reason":"重复 URL，可以关闭重复项"},{"tabId":456,"decision":"unsure","reason":"文档页面，无法判断是否仍需要"}]}`,
          },
          { role: 'user', content: userContent },
        ],
        temperature: 0.1,
        max_tokens: 2000,
      }),
      signal: controller.signal,
    })

    clearTimeout(timeout)

    if (!response.ok) {
      const errText = await response.text()
      return { data: null, error: `API 返回 ${response.status}: ${errText.slice(0, 100)}` }
    }

    const data = await response.json()
    const content = data.choices?.[0]?.message?.content
    if (!content) return { data: null, error: 'AI 返回空内容' }

    const parsed = parseJsonContent(content) as { items?: CleanupDecision[] }
    const ids = new Set(limitedCandidates.map(c => c.id))
    const decisions = (parsed.items ?? [])
      .filter(item => ids.has(item.tabId))
      .map(item => ({
        tabId: item.tabId,
        decision: item.decision === 'close' || item.decision === 'keep' || item.decision === 'unsure' ? item.decision : 'unsure',
        reason: item.reason || 'AI 未提供理由',
      }))

    return { data: decisions }
  } catch (err) {
    if ((err as Error).name === 'AbortError') return { data: null, error: 'AI 请求超时 (30s)' }
    if (err instanceof SyntaxError) return { data: null, error: `AI 返回格式异常: ${err.message}` }
    return { data: null, error: `网络错误: ${(err as Error).message}` }
  }
}

function mapCachedResult(
  result: Array<{ title: string; color: string; urls: string[] }>,
  tabs: Array<{ index: number; title: string; url: string }>,
): AIGroupResponse {
  const urlToIndex = new Map(tabs.map(t => [t.url, t.index]))
  return {
    groups: result.map(g => ({
      title: g.title,
      color: g.color,
      indices: g.urls.map(u => urlToIndex.get(u)).filter((i): i is number => i !== undefined),
    })),
  }
}

// --- 分组编排：规则 → 缓存 → AI → 本地聚类 ---

export interface TabInput {
  index: number
  title: string
  url: string
}

export interface GroupPlanItem {
  title: string
  color: GroupColor
  urls: string[]
  source: 'rule' | 'cache' | 'ai' | 'local'
}

export interface GroupPlan {
  groups: GroupPlanItem[]
  /** 真正送去 AI 的标签数，0 表示这次没花 token */
  aiTabCount: number
  error?: string
}

// 缓存整份 URL→分组 的映射，而不是"这批标签的哈希"。
// 原来的做法只要开/关任意一个标签就整体失效，命中率接近 0。
const ASSIGNMENT_CACHE_KEY = 'url-assignments'

function toRegex(pattern: string): RegExp | null {
  const trimmed = pattern.trim()
  if (!trimmed) return null
  const escaped = trimmed.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  try {
    return new RegExp(escaped, 'i')
  } catch {
    return null
  }
}

function normalizeColor(color: string): GroupColor {
  return (COLOR_POOL as string[]).includes(color) ? (color as GroupColor) : 'blue'
}

function registrableDomain(url: string): string {
  try {
    const host = new URL(url).hostname
    const parts = host.split('.')
    return parts.length > 2 ? parts.slice(-2).join('.') : host
  } catch {
    return 'other'
  }
}

// 标题分词：中英文都切，丢掉太短的和纯数字的
function titleTokens(title: string): Set<string> {
  const raw = title.toLowerCase().split(/[^a-z0-9一-龥]+/i)
  const out = new Set<string>()
  for (const token of raw) {
    if (token.length < 2) continue
    if (/^\d+$/.test(token)) continue
    out.add(token)
  }
  return out
}

/**
 * 本地聚类兜底。比纯按域名分好：先按主域名聚，
 * 再把孤立标签按标题词重叠挂到最相近的簇上，实在挂不上才进"其他"。
 */
export function clusterLocally(tabs: TabInput[]): GroupPlanItem[] {
  const byDomain = new Map<string, TabInput[]>()
  for (const t of tabs) {
    const domain = registrableDomain(t.url)
    const list = byDomain.get(domain) ?? []
    list.push(t)
    byDomain.set(domain, list)
  }

  const clusters: Array<{ title: string; members: TabInput[]; tokens: Set<string> }> = []
  const orphans: TabInput[] = []

  for (const [domain, members] of byDomain) {
    if (members.length >= 2) {
      const tokens = new Set<string>()
      for (const m of members) for (const tk of titleTokens(m.title)) tokens.add(tk)
      clusters.push({ title: domain, members, tokens })
    } else {
      orphans.push(...members)
    }
  }

  const leftover: TabInput[] = []
  for (const orphan of orphans) {
    const tokens = titleTokens(orphan.title)
    let best: (typeof clusters)[number] | null = null
    let bestScore = 0
    for (const cluster of clusters) {
      let score = 0
      for (const tk of tokens) if (cluster.tokens.has(tk)) score++
      if (score > bestScore) { bestScore = score; best = cluster }
    }
    if (best && bestScore >= 1) best.members.push(orphan)
    else leftover.push(orphan)
  }

  if (leftover.length > 0) {
    clusters.push({ title: '其他', members: leftover, tokens: new Set() })
  }

  return clusters.map((c, i) => ({
    title: c.title,
    color: COLOR_POOL[i % COLOR_POOL.length],
    urls: c.members.map(m => m.url),
    source: 'local' as const,
  }))
}

async function readAssignments(): Promise<Map<string, { title: string; color: GroupColor }>> {
  const cached = await storage.aiCache.get(ASSIGNMENT_CACHE_KEY)
  const map = new Map<string, { title: string; color: GroupColor }>()
  if (!cached) return map
  for (const group of cached.result) {
    for (const url of group.urls) {
      map.set(url, { title: group.title, color: normalizeColor(group.color) })
    }
  }
  return map
}

async function writeAssignments(groups: GroupPlanItem[], model: string): Promise<void> {
  // 只缓存 AI 的判断结果。规则是每次现算的，本地聚类没有复用价值。
  const worth = groups.filter(g => g.source === 'ai' || g.source === 'cache')
  if (worth.length === 0) return
  await storage.aiCache.put({
    key: ASSIGNMENT_CACHE_KEY,
    result: worth.map(g => ({ title: g.title, color: g.color, urls: g.urls })),
    model,
    createdAt: Date.now(),
  })
}

function mergeByTitle(groups: GroupPlanItem[]): GroupPlanItem[] {
  const merged = new Map<string, GroupPlanItem>()
  for (const g of groups) {
    if (g.urls.length === 0) continue
    const existing = merged.get(g.title)
    if (existing) {
      for (const url of g.urls) if (!existing.urls.includes(url)) existing.urls.push(url)
    } else {
      merged.set(g.title, { ...g, urls: [...g.urls] })
    }
  }
  // 颜色去重，避免相邻分组撞色
  return [...merged.values()].map((g, i) => ({ ...g, color: COLOR_POOL[i % COLOR_POOL.length] }))
}

/**
 * 全局组数上限。prompt 里的上限只约束单次 AI 调用，规则组和缓存组不受它管，
 * 所以最终还要在这里兜一刀：留下最大的几组，剩下的全部并进「其他」。
 */
function capGroups(groups: GroupPlanItem[], maxGroups: number): GroupPlanItem[] {
  if (groups.length <= maxGroups) return groups

  const sorted = [...groups].sort((a, b) => b.urls.length - a.urls.length)
  const kept = sorted.slice(0, maxGroups - 1).map(g => ({ ...g, urls: [...g.urls] }))
  const overflow = sorted.slice(maxGroups - 1)
  console.warn(`[Sift] 分组数 ${groups.length} 超过上限 ${maxGroups}，合并到「其他」:`, overflow.map(g => g.title))

  const overflowUrls = overflow.flatMap(g => g.urls)
  const others = kept.find(g => g.title === '其他')
  if (others) {
    for (const url of overflowUrls) if (!others.urls.includes(url)) others.urls.push(url)
  } else {
    kept.push({ title: '其他', color: 'blue', urls: overflowUrls, source: 'local' })
  }

  return kept.map((g, i) => ({ ...g, color: COLOR_POOL[i % COLOR_POOL.length] }))
}

export async function planGroups(
  tabs: TabInput[],
  config: AppConfig,
  opts: { forceRefresh?: boolean } = {},
): Promise<GroupPlan> {
  const assigned = new Set<string>()
  const out: GroupPlanItem[] = []

  // 1. 规则先行。命中的标签完全不进 AI 请求，省 token 且结果确定。
  for (const rule of config.grouping.rules ?? []) {
    const re = toRegex(rule.pattern)
    if (!re) continue
    const hits = tabs.filter(t => !assigned.has(t.url) && (re.test(t.url) || re.test(t.title)))
    if (hits.length === 0) continue
    hits.forEach(t => assigned.add(t.url))
    out.push({ title: rule.title, color: rule.color, urls: hits.map(t => t.url), source: 'rule' })
  }

  // 2. 复用上次 AI 给出的 URL→分组 映射，只有没见过的标签才需要重新问
  if (!opts.forceRefresh) {
    const cache = await readAssignments()
    const byTitle = new Map<string, GroupPlanItem>()
    for (const t of tabs) {
      if (assigned.has(t.url)) continue
      const hit = cache.get(t.url)
      if (!hit) continue
      assigned.add(t.url)
      const group = byTitle.get(hit.title) ?? { title: hit.title, color: hit.color, urls: [], source: 'cache' as const }
      group.urls.push(t.url)
      byTitle.set(hit.title, group)
    }
    out.push(...byTitle.values())
  }

  // 3. 剩下的交给 AI
  const remaining = tabs.filter(t => !assigned.has(t.url))
  if (remaining.length === 0) {
    return { groups: capGroups(mergeByTitle(out), MAX_GROUPS), aiTabCount: 0 }
  }

  // 已有组名一并交给 AI，否则它看不到规则/缓存定下的组，会造出同义的新组
  const reindexed = remaining.map((t, i) => ({ index: i, title: t.title, url: t.url }))
  const { data, error } = await groupTabsWithAI(reindexed, config, true, {
    maxGroups: Math.max(2, MAX_GROUPS - out.length),
    existingTitles: [...new Set(out.map(g => g.title))],
  })

  if (!data) {
    // 4. AI 不可用：剩余标签走本地聚类，已经算好的规则/缓存分组照常保留
    const local = clusterLocally(remaining)
    return { groups: capGroups(mergeByTitle([...out, ...local]), MAX_GROUPS), aiTabCount: remaining.length, error }
  }

  const aiGroups: GroupPlanItem[] = data.groups
    .filter(g => g.indices.length >= 1)
    .map(g => ({
      title: g.title,
      color: normalizeColor(g.color),
      urls: g.indices.map(i => reindexed[i]?.url).filter((u): u is string => !!u),
      source: 'ai' as const,
    }))

  // AI 漏掉的标签不能凭空消失，兜到"其他"。出现漏标就是 prompt 没被遵守，打日志好排查
  const covered = new Set(aiGroups.flatMap(g => g.urls))
  const missed = remaining
    .map((tab, index) => ({ tab, index }))
    .filter(({ tab }) => !covered.has(tab.url))
  if (missed.length > 0) {
    console.warn(
      `[Sift] AI 未覆盖 ${missed.length}/${remaining.length} 个标签，兜进「其他」:`,
      missed.map(m => `[${m.index}] ${m.tab.title}`),
    )
    aiGroups.push({ title: '其他', color: 'blue', urls: missed.map(m => m.tab.url), source: 'local' })
  }

  const merged = capGroups(mergeByTitle([...out, ...aiGroups]), MAX_GROUPS)
  await writeAssignments(merged, config.ai.model)
  return { groups: merged, aiTabCount: remaining.length }
}

// Fallback: group by domain
export function groupTabsByDomain(
  tabs: Array<{ index: number; title: string; url: string }>,
): AIGroupResponse {
  const domainMap = new Map<string, number[]>()
  tabs.forEach(t => {
    try {
      const domain = new URL(t.url).hostname || 'other'
      if (!domainMap.has(domain)) domainMap.set(domain, [])
      domainMap.get(domain)!.push(t.index)
    } catch {
      if (!domainMap.has('other')) domainMap.set('other', [])
      domainMap.get('other')!.push(t.index)
    }
  })

  const colors = ['blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange']
  const groups = Array.from(domainMap.entries()).map(([domain, indices], i) => ({
    title: domain,
    color: colors[i % colors.length],
    indices,
  }))

  return { groups }
}
