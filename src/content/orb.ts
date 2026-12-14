import { HOST_ATTR } from '../lib/mode'
import type { WhoAmI } from '../lib/mode'
import { storage } from '../lib/storage'

// 页面上的入口。它本身不碰 chrome.tabs——那些 API 内容脚本调不到。
// 点开后挂一个指向 orb.html 的 iframe，那是扩展页，能直接调全套扩展 API，
// 于是 lib/ 里的逻辑原样复用，不需要把一切都塞进消息里中转。
//
// 默认位置在左边缘中部而不是左下角：左下角是 cookie 横幅、返回顶部、客服气泡的
// 法定领地，用户对那儿有横幅盲区。中部高度没有这个问题。
// 但中部也会撞上页面自己的侧边工具条，所以把手可以上下拖，位置全局共享一份。
//
// 面板刻意做成「浮动卡片」而不是贴边全高栏：不贴边、不全高、不推布局。
// 用户已经开着原生垂直标签栏了，再来一根贴边全高的栏就是横向被吃两次。
//
// 把手本身是「线头」：静止时只有一条贴边的渐变线，鼠标靠近才探出头；
// 点开时面板从线头方向轻弹出现，关上时沿同一路径轻收淡出。

type PanelOrigin = 'handle' | 'center'

/** 静止时只有一条贴边的渐变线 */
const THREAD_W = 3
const THREAD_H = 28
/** 鼠标靠近后探出来的头 */
const PILL_W = 26
const PILL_H = 52
/** 按钮本身是一块固定大小的命中区：线头太细，点不到也抓不住 */
const HIT_W = 26
const HIT_H = 56
/** 鼠标进到以线头为中心的这个椭圆里就开始探头，越近探得越多 */
const NEAR_X = 44
const NEAR_Y = 72
/** 探头进度 = (1 - 归一化距离) * 这个系数。乘一下是为了让命中区里基本都是探满的，
 *  椭圆靠外的那一圈才看得出「越近越大」的渐变 */
const NEAR_GAIN = 1.6
/** 拖动位移超过这个值才算拖，否则仍然当点击处理——不然轻微手抖就展不开面板了 */
const DRAG_SLOP = 4
/** 线头上下各留一点，别顶到视口边缘 */
const EDGE_PAD = 8
/**
 * 面板与视口左边缘的距离。留一点缝——贴死了它就读作第二根侧栏；
 * 线头只有 3px，缝一大面板就像飘在半空。鼠标回到线头上时胶囊会压在面板左缘上，像别在面板上的一枚书签。
 */
const PANEL_GAP = 16
const MAX_W = 360
const MAX_H = 520
/** 面板开合动效时长，以及首次创建 iframe 等待首帧就绪的兜底超时 */
const OPEN_FADE_MS = 200
const OPEN_MOVE_MS = 240
const FADE_MS = 160
const READY_FALLBACK_MS = 400
const PANEL_LOOK =
  'border-radius: 14px; background: #1c1c1c;' +
  'box-shadow: 0 0 0 1px rgba(255,255,255,0.08), 0 20px 60px rgba(0,0,0,0.55);'

const EXT_ORIGIN = new URL(chrome.runtime.getURL('')).origin
// 扩展 reload 后，旧内容脚本的 chrome.runtime 会失效；提前缓存 URL，旧把手仍能挂载新版 iframe。
const ORB_URL = chrome.runtime.getURL('orb.html')
// 阻尼弹簧曲线（超调约 4.6%）。比 cubic-bezier 那种只能拐两下的曲线更像个有质量的东西
const SPRING = 'linear(0, 0.063 4%, 0.209 8%, 0.385 12%, 0.559 16%, 0.710 20%, 0.832 24%, 0.921 28%, 0.982 32%, 1.020 36%, 1.039 40%, 1.046 44%, 1.044 48%, 1.038 52%, 1.030 56%, 1.022 60%, 1.015 64%, 1.009 68%, 1.005 72%, 1.001 76%, 0.999 80%, 0.998 84%, 0.998 88%, 0.998 92%, 0.998 96%, 0.999 100%)'

let host: HTMLDivElement | null = null
let shadow: ShadowRoot | null = null
let handle: HTMLButtonElement | null = null
let frame: HTMLIFrameElement | null = null
let frameReady = false
let readyTimer: ReturnType<typeof setTimeout> | null = null
let pendingOrigin: PanelOrigin | null = null
let themeReady: Promise<void> | null = null
let whoami: WhoAmI | null = null
/** 把手垂直位置，视口高度的比例。默认中部，见文件头的选址说明 */
let orbTop = 0.5
/**
 * 面板收起时只是藏起来，不销毁 iframe——销毁等于把整个 React 应用连同对话一起扔掉，
 * 每次展开都变成全新会话。藏起来则连滚动位置和输入框草稿都还在。
 */
let panelOpen = false
let opening = false
/** 探头进度 0..1 */
let near = 0
/**
 * 面板刚从线头里长出去。从这一刻起线头要缩回去，哪怕鼠标还停在它上面；
 * 等鼠标走了再恢复探头，否则线头看起来根本没离开过边缘。
 */
let launched = false

const STYLE = `
.handle {
  position: absolute; left: 0; top: 50%; z-index: 2;
  width: ${HIT_W}px; height: ${HIT_H}px;
  margin: 0; padding: 0; border: 0; background: none; outline: none;
  cursor: pointer; pointer-events: auto;
  /* 触屏上按住拖要归我们处理，否则浏览器先把它当成滚动手势 */
  touch-action: none;
  /* --near 是探头进度 0..1，由鼠标靠近程度写进来（见 onDocPointerMove）。
     键盘聚焦、拖动、触屏没有「靠近」这回事，用 --near-f 直接顶到满。 */
  --near: 0; --near-f: 0;
  --p: max(var(--near), var(--near-f));
  transform: translateY(-50%);
  animation: st-handle-in 560ms ${SPRING} both;
}
.handle:focus-visible { --near-f: 1; }
.handle:focus-visible .pill { outline: 2px solid #a5b4fc; outline-offset: 3px; }
/* 只换光标。不能在这写 animation:none——松手撤掉属性会让入场动画重头再放一遍。
   入场动画只碰 opacity 和 transform，跟拖动改的 top 不冲突，放着不管即可。 */
.handle[data-dragging="1"] { --near-f: 1; cursor: grabbing; }
@media (hover: none) { .handle { --near-f: 1; } }

/* 按钮自己不画东西，画面全在这块胶囊上。静止时宽 ${THREAD_W}px，露出来的只有左边那道渐变（::before），
   所以静止态看起来就是一条线；所谓探头，是深色的身子从线里往右长开。
   静止态故意收得这么小，深色片在浅色页和深色页上都立得住，靠的是那道渐变而不是块头；
   「找不找得到」交给靠近就探头来解决。 */
.pill {
  position: absolute; left: 0; top: 50%;
  box-sizing: border-box;
  width: calc(${THREAD_W}px + ${PILL_W - THREAD_W}px * var(--p));
  height: calc(${THREAD_H}px + ${PILL_H - THREAD_H}px * var(--p));
  padding: 0 0 0 ${THREAD_W}px;
  border: 0; border-radius: 0 13px 13px 0;
  background: #16161a;
  display: flex; align-items: center; justify-content: center;
  overflow: hidden;
  transform: translateY(-50%);
  opacity: calc(.78 + .22 * var(--p));
  box-shadow: 0 0 0 1px rgba(255,255,255,0.10), 2px 0 12px rgba(0,0,0,0.30);
  /* 一条弹簧曲线两用：靠近时探头跟手又带一点滞后，离开时同一条曲线负责弹回去 */
  transition: width 240ms ${SPRING}, height 240ms ${SPRING}, opacity 200ms ease, scale 420ms ${SPRING};
}
/* 按下去压扁，松开弹回。按下要跟手所以走短曲线，松开的弹回交给上面那条弹簧 */
.handle:active .pill { scale: .86 .92; transition: width 240ms ${SPRING}, height 240ms ${SPRING}, opacity 200ms ease, scale 90ms ease-out; }
/* 拖的时候顺着拖的方向拉长，松手自己弹回去 */
.handle[data-dragging="1"] .pill { scale: .82 1.16; transition: width 240ms ${SPRING}, height 240ms ${SPRING}, opacity 200ms ease, scale 160ms ease-out; }

.pill::before {
  content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: ${THREAD_W}px;
  background: linear-gradient(180deg, #818cf8, #22d3ee);
}
/* 面板开着时线头是亮的：面板就是从这儿长出来的，再点一下能收回去 */
.handle[data-open="1"] .pill { opacity: 1; }
.handle[data-open="1"] .pill::before { background: linear-gradient(180deg, #a5b4fc, #67e8f9); }
/* 整理时线头流光：不用探头，余光就看得出在干活 */
.handle[data-busy="1"] .pill::before {
  background: linear-gradient(180deg, #22d3ee, #818cf8, #22d3ee);
  background-size: 100% 200%;
  animation: st-flow 1.1s linear infinite;
}

@keyframes st-handle-in {
  from { opacity: 0; transform: translate(-10px, -50%); }
  to   { opacity: 1; transform: translate(0, -50%); }
}
@keyframes st-flow { to { background-position: 0 -200%; } }
@keyframes st-sort {
  0%, 100% { width: 13px; }
  50%      { width: 6px; }
}

/* 三条错位横杠，探出头时对齐并点亮——这个扩展干的就是把乱标签变整齐 */
.mark {
  display: flex; flex-direction: column; gap: 3.5px; align-items: flex-start;
  width: 13px;
  opacity: var(--p);
  transition: opacity 160ms ease;
}
.mark i {
  display: block; height: 2px; border-radius: 1px;
  width: var(--w); margin-left: var(--x);
  background: #9a9aa6;
  transition: width 280ms ${SPRING}, margin-left 280ms ${SPRING}, background 200ms ease;
  transition-delay: var(--d);
}
:is(.handle:hover, .handle:focus-visible, .handle[data-open="1"]) .mark i {
  margin-left: 0;
  background: linear-gradient(90deg, #818cf8, #22d3ee);
}
:is(.handle:hover, .handle:focus-visible, .handle[data-open="1"]) .mark i:nth-child(1) { width: 13px; }
:is(.handle:hover, .handle:focus-visible, .handle[data-open="1"]) .mark i:nth-child(2) { width: 9px; }
:is(.handle:hover, .handle:focus-visible, .handle[data-open="1"]) .mark i:nth-child(3) { width: 11px; }

.handle[data-busy="1"] .mark i {
  margin-left: 0;
  background: linear-gradient(90deg, #818cf8, #22d3ee);
  animation: st-sort 900ms ease-in-out infinite;
  animation-delay: var(--d);
}

.panel {
  position: absolute;
  /* iframe 有浏览器默认的 2px 凹槽边框，不归零的话浅色面板四周会多出一圈「左上深、右下浅」的边 */
  border: 0;
  ${PANEL_LOOK}
  opacity: 0; pointer-events: none;
  /* 收起后要彻底不可交互，但 iframe 得留着。visibility 延到过渡结束再切，
     展开时立即切——不然淡出还没跑完就先消失了 */
  visibility: hidden;
  transition: opacity 220ms ${SPRING}, transform 220ms ${SPRING}, visibility 0s 220ms;
}
.panel[data-in="1"] {
  opacity: 1; visibility: visible; pointer-events: auto;
  transition: opacity 220ms ${SPRING}, transform 220ms ${SPRING}, visibility 0s;
}
/* 把手点开的：真实面板单层开合，只动 transform 和 opacity，不改 iframe 尺寸也不盖空白替身 */
.panel[data-origin="handle"] {
  transform-origin: left var(--oy, 50%);
  transition: opacity ${FADE_MS}ms ease-out, visibility 0s;
}
/* 快捷键召唤的：居中偏上缩放弹出 */
.panel[data-origin="center"] { transform: translateX(-50%) scale(0.96); }
.panel[data-origin="center"][data-in="1"] { transform: translateX(-50%) scale(1); }

@media (prefers-reduced-motion: no-preference) {
  .panel[data-origin="handle"]:not([data-in]) {
    transform: translateX(-12px) scale(.95);
    transition: opacity ${FADE_MS}ms ease-out, transform ${FADE_MS}ms ease-in, visibility 0s ${FADE_MS}ms;
  }
  .panel[data-origin="handle"][data-in="1"] {
    transform: none;
    transition: opacity ${OPEN_FADE_MS}ms ease-out, transform ${OPEN_MOVE_MS}ms ${SPRING}, visibility 0s;
  }
}

/* 首次加载预热态：保持 visibility:visible 让跨站 iframe 正常提交首帧，同时 opacity:0 不可见不挡点击 */
.panel[data-origin="handle"][data-priming="1"],
.panel[data-origin="center"][data-priming="1"] {
  visibility: visible;
  transition: none;
}

/* 浅色面板：底色跟面板自己的底色一致，阴影换成轻的，深色面板保持原样。 */
.panel[data-light] {
  background: #f7f7f8;
  box-shadow: 0 0 0 1px rgba(0,0,0,0.08), 0 12px 32px rgba(0,0,0,0.18);
}

@media (prefers-reduced-motion: reduce) {
  .handle, .pill, .mark, .mark i, .panel { animation: none !important; transition-duration: 1ms !important; }
}
`

const MARK = `
<span class="mark">
  <i style="--w:10px; --x:1px; --d:0ms"></i>
  <i style="--w:6px;  --x:0px; --d:45ms"></i>
  <i style="--w:8px;  --x:3px; --d:90ms"></i>
</span>`

function mount() {
  if (host) return
  // 新挂出来的是一根干净的线头：上一段留下的探头状态不接着用
  near = 0
  launched = false

  host = document.createElement('div')
  // 宿主必须铺满视口：子元素用百分比定位（线头 top:50%、居中面板 left:50%），
  // 宿主要是零尺寸，百分比会全部塌缩到 0。
  // pointer-events:none 让它不拦截页面点击，线头和面板各自再收回来。
  // all:initial 挡住页面样式（继承属性会穿透 shadow 边界），必须写在最前面。
  host.style.cssText =
    'all: initial; position: fixed; inset: 0; pointer-events: none; z-index: 2147483647;'
  host.setAttribute(HOST_ATTR, '')

  shadow = host.attachShadow({ mode: 'closed' })
  const style = document.createElement('style')
  style.textContent = STYLE
  shadow.appendChild(style)

  handle = document.createElement('button')
  handle.type = 'button'
  handle.className = 'handle'
  // 不在这写快捷键：它可能被用户改过，写死就成了假话。真实绑定在设置页里显示
  handle.title = 'Sift — AI 整理标签（可上下拖动）'
  handle.innerHTML = `<span class="pill">${MARK}</span>`
  handle.style.top = `${orbTop * 100}%`
  handle.addEventListener('click', e => {
    e.stopPropagation()
    // 刚拖完的那一下不算点击，否则松手就把面板弹出来了
    if (justDragged) { justDragged = false; return }
    togglePanel('handle')
  })
  handle.addEventListener('pointerdown', onHandlePointerDown)
  // 鼠标从线头上走了，之后它才重新有「靠近」可言
  handle.addEventListener('pointerleave', () => { launched = false })
  shadow.appendChild(handle)

  // 面板的主题存在 storage 里，iframe 底色、阴影和初始 URL 参数要跟着走。读一次，之后听变更
  themeReady = chrome.storage.local.get('theme')
    .then(({ theme }) => applyPanelTheme(typeof theme === 'string' ? theme : undefined))
    .catch(() => { /* 扩展上下文失效 */ })
  chrome.storage.onChanged.addListener(onThemeChanged)

  document.documentElement.appendChild(host)

  document.addEventListener('click', onDocClick, true)
  document.addEventListener('keydown', onKeyDown, true)
  document.addEventListener('pointermove', onDocPointerMove, { passive: true })
  document.addEventListener('pointerout', onDocPointerOut)
  window.addEventListener('blur', onBlur)
  document.addEventListener('fullscreenchange', onFullscreen)
}

function unmount() {
  closePanel()
  clearReadyTimer()
  // 切回侧栏形态是真的要走了，这时才销毁 iframe
  chrome.storage.onChanged.removeListener(onThemeChanged)
  frame?.remove()
  frame = null
  frameReady = false
  pendingOrigin = null
  themeReady = null
  document.removeEventListener('click', onDocClick, true)
  document.removeEventListener('keydown', onKeyDown, true)
  document.removeEventListener('pointermove', onDocPointerMove)
  document.removeEventListener('pointerout', onDocPointerOut)
  window.removeEventListener('blur', onBlur)
  document.removeEventListener('fullscreenchange', onFullscreen)
  host?.remove()
  host = null
  shadow = null
  handle = null
}

// --- 探头 ---
/**
 * 鼠标靠近左缘时线头逐渐探头。监听挂在 document 上而不是线头上：感应区能比线头大一圈，
 * 又不占页面一点点击面积（宿主是 pointer-events:none，事件照常落到页面上）。
 * 线头的位置完全由 orbTop 和视口高算得，所以不用 getBoundingClientRect 去逼页面重排。
 * 绝大多数鼠标移动在第一个判断就返回了，每个页面挂一个这样的监听不心疼。
 */
function onDocPointerMove(e: PointerEvent) {
  if (!handle || (e.pointerType !== 'mouse' && e.pointerType !== 'pen')) return
  if (e.clientX > NEAR_X) return setNear(0)
  const dy = Math.abs(e.clientY - orbTop * window.innerHeight)
  if (dy > NEAR_Y) return setNear(0)
  setNear(Math.min(1, (1 - Math.hypot(e.clientX / NEAR_X, dy / NEAR_Y)) * NEAR_GAIN))
}

/**
 * 鼠标离开窗口、或者钻进页面自己的 iframe，之后就不会再有 pointermove 了，探头得在这儿收回来。
 * Chrome 的竖标签栏就在页面左边，鼠标从线头划回标签栏走的正是这条路。
 */
function onDocPointerOut(e: PointerEvent) {
  if (!e.relatedTarget) setNear(0)
}

function onBlur() {
  setNear(0)
}

function setNear(v: number) {
  if (launched) v = 0
  if (Math.abs(v - near) < 0.01) return
  near = v
  handle?.style.setProperty('--near', v.toFixed(3))
}

// --- 把手拖动 ---
// 用 pointer capture 而不是往 document 上挂 move/up：页面可能在捕获阶段吞事件，
// 也可能鼠标滑进 iframe，捕获后这两种情况都不会丢事件。
let justDragged = false

function onHandlePointerDown(e: PointerEvent) {
  if (!handle || e.button !== 0) return
  // pointercancel 走不到 click，标志会留到下一次误伤真点击，每次按下先清干净
  justDragged = false
  const startY = e.clientY
  const startTop = orbTop * window.innerHeight
  let moved = false

  // 阻止页面开始选中文字
  e.preventDefault()
  handle.setPointerCapture(e.pointerId)

  const onMove = (ev: PointerEvent) => {
    const dy = ev.clientY - startY
    if (!moved && Math.abs(dy) < DRAG_SLOP) return
    if (!moved) { moved = true; handle?.setAttribute('data-dragging', '1') }
    orbTop = clampTop(startTop + dy)
    if (handle) handle.style.top = `${orbTop * 100}%`
    // 面板开着就跟着走，不然把手和面板会脱节
    if (frame && panelOpen) layoutPanel(frame, (frame.dataset.origin as PanelOrigin) ?? 'handle')
  }

  const onUp = () => {
    handle?.removeEventListener('pointermove', onMove)
    handle?.removeEventListener('pointerup', onUp)
    handle?.removeEventListener('pointercancel', onUp)
    handle?.removeAttribute('data-dragging')
    if (!moved) return
    justDragged = true
    storage.config.get()
      .then(cfg => storage.config.set({ ui: { ...cfg.ui, orbTop } }))
      .catch(() => { /* 扩展上下文失效，位置这次不落盘，下次进页面回到原处 */ })
  }

  handle.addEventListener('pointermove', onMove)
  handle.addEventListener('pointerup', onUp)
  handle.addEventListener('pointercancel', onUp)
}

/** 把像素位置夹回视口内，并换算成比例。按钮是 translateY(-50%)，所以上下各要留半个身位 */
function clampTop(px: number): number {
  const half = HIT_H / 2
  const min = half + EDGE_PAD
  const max = Math.max(min, window.innerHeight - half - EDGE_PAD)
  return Math.min(max, Math.max(min, px)) / window.innerHeight
}

// 全屏看视频时不该有东西挂在上面
function onFullscreen() {
  if (!host) return
  const full = !!document.fullscreenElement
  host.style.display = full ? 'none' : ''
  if (full) closePanel()
}

function onDocClick(e: MouseEvent) {
  if (!panelOpen || !host) return
  // 面板里的点击不会冒泡到页面（iframe 吞掉了），能走到这儿的都是面板外
  if (e.composedPath().includes(host)) return
  closePanel()
}

function onKeyDown(e: KeyboardEvent) {
  // 面板打开时焦点通常在 iframe 里，ESC 由面板自己 postMessage 回来；
  // 这里兜住焦点还在页面上的情况
  if (e.key === 'Escape' && panelOpen) closePanel()
}

async function togglePanel(origin: PanelOrigin) {
  if (panelOpen) closePanel()
  else await openPanel(origin)
}

async function openPanel(origin: PanelOrigin) {
  if (!shadow || panelOpen || opening) return

  // 已经建过就直接复用，对话、滚动位置、输入框草稿全都还在
  if (frame) {
    panelOpen = true
    handle?.setAttribute('data-open', '1')
    unfold(origin)
    tellPanel({ visible: true })
    return
  }

  opening = true
  try {
    // whoami 只用于锁定窗口；顺便等初始 theme 读完，避免首帧 URL 漏掉浅色主题导致闪色。
    if (!whoami || panelTheme === undefined) {
      await Promise.all([
        !whoami
          ? chrome.runtime.sendMessage({ type: 'side-tabs:whoami' })
              .then(res => { whoami = res })
              .catch(() => { whoami = {} })
          : null,
        themeReady,
      ])
    }

    if (!shadow || frame || panelOpen) return

    const url = new URL(ORB_URL)
    if (whoami?.windowId != null) url.searchParams.set('windowId', String(whoami.windowId))
    if (whoami?.tabId != null) url.searchParams.set('tabId', String(whoami.tabId))
    url.searchParams.set('theme', panelTheme === 'light' ? 'light' : 'dark')

    frame = document.createElement('iframe')
    frame.className = 'panel'
    applyPanelTheme()
    frame.src = url.toString()
    frame.addEventListener('load', () => tellPanel({ visible: panelOpen }), { once: true })

    shadow.appendChild(frame)
    panelOpen = true
    handle?.setAttribute('data-open', '1')
    unfold(origin)
  } finally {
    opening = false
  }
}

/** 面板怎么出场：首次打开等首帧就绪后单层入场，之后直接从对应入口弹出 */
function unfold(origin: PanelOrigin) {
  if (!frame) return
  if (!frameReady) {
    layoutPanel(frame, origin)
    frame.setAttribute('data-priming', '1')
    pendingOrigin = origin
    clearReadyTimer()
    readyTimer = setTimeout(onFrameReady, READY_FALLBACK_MS)
    return
  }
  // 刚开始收起就又点开，直接从当前状态反向过渡回去。
  if (origin === 'handle' && frame.dataset.origin === 'handle' && getComputedStyle(frame).visibility === 'visible') {
    frame.setAttribute('data-in', '1')
    return
  }
  layoutPanel(frame, origin)
  tuckHandleIfLaunched(origin)
  // 下一帧再加 data-in，否则初始态和终态在同一帧，过渡不会跑
  const el = frame
  requestAnimationFrame(() => {
    if (panelOpen && frame === el && el.dataset.origin === origin) el.setAttribute('data-in', '1')
  })
}

function onFrameReady() {
  if (frameReady) return
  clearReadyTimer()
  frameReady = true
  if (!panelOpen || !frame) {
    pendingOrigin = null
    return
  }
  const origin = pendingOrigin ?? ((frame.dataset.origin as PanelOrigin) || 'handle')
  pendingOrigin = null
  frame.removeAttribute('data-priming')
  tuckHandleIfLaunched(origin)
  frame.setAttribute('data-in', '1')
}

function clearReadyTimer() {
  if (readyTimer == null) return
  clearTimeout(readyTimer)
  readyTimer = null
}

function tuckHandleIfLaunched(origin: PanelOrigin) {
  if (origin === 'handle' && !reduceMotion()) {
    // 只有鼠标正停在线头上才需要压住探头，等鼠标离开再恢复。
    launched = handle?.matches(':hover') === true
    setNear(0)
  } else {
    launched = false
  }
}

const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/** 尺寸和位置每次展开都重算：窗口可能被缩放过，入口也可能换了 */
function layoutPanel(el: HTMLIFrameElement, origin: PanelOrigin) {
  const width = Math.min(MAX_W, window.innerWidth - PANEL_GAP - 20)
  const height = Math.min(MAX_H, window.innerHeight - 80)
  let top: number

  el.dataset.origin = origin
  el.style.width = `${width}px`
  el.style.height = `${height}px`

  if (origin === 'handle') {
    // 以把手为中心展开，保持「从把手旁边长出来」的锚定感；贴边时夹回视口内
    const centered = orbTop * window.innerHeight - height / 2
    const maxTop = Math.max(24, window.innerHeight - height - 24)
    top = Math.min(maxTop, Math.max(24, centered))
    const oy = Math.max(16, Math.min(height - 16, orbTop * window.innerHeight - top))
    el.style.left = `${PANEL_GAP}px`
    el.style.setProperty('--oy', `${Math.round(oy)}px`)
  } else {
    // 居中偏上：整屏正中会显得沉，偏上一点更像被召唤出来的
    top = Math.max(24, (window.innerHeight - height) * 0.32)
    el.style.left = '50%'
  }
  el.style.top = `${top}px`
}

/** 面板藏起来时别再跟着标签事件空转——这个扩展自己就是管标签开销的 */
function tellPanel(payload: { visible: boolean }) {
  frame?.contentWindow?.postMessage({ source: 'sift-host', ...payload }, EXT_ORIGIN)
}

/**
 * 面板是深色还是浅色由面板自己定，存在 storage 的 theme 里。iframe 的底色、阴影要跟它一致。
 * 主题标在闭合 shadow 里的元素上，不挂在宿主节点上：宿主是页面看得见的，没必要把用户的主题设置漏给页面。
 */
let panelTheme: string | undefined

function applyPanelTheme(theme: string | undefined = panelTheme) {
  panelTheme = theme
  const light = theme === 'light'
  frame?.toggleAttribute('data-light', light)
}

function onThemeChanged(changes: Record<string, chrome.storage.StorageChange>, area: string) {
  const next = changes.theme?.newValue
  if (area === 'local' && typeof next === 'string') applyPanelTheme(next)
}

function closePanel() {
  if (!frame || !panelOpen) return
  panelOpen = false
  launched = false
  pendingOrigin = null
  clearReadyTimer()
  frame.removeAttribute('data-priming')
  frame.removeAttribute('data-in')
  handle?.removeAttribute('data-open')
  handle?.removeAttribute('data-busy')
  tellPanel({ visible: false })
}

// 面板是 iframe，里面的事件出不来，首帧就绪、收起和忙碌状态都得它自己喊
window.addEventListener('message', e => {
  if (e.origin !== EXT_ORIGIN) return
  if (!frame || e.source !== frame.contentWindow) return
  if (e.data?.source !== 'side-tabs') return

  if (e.data.type === 'ready') onFrameReady()
  if (e.data.type === 'close') closePanel()
  // 整理跑起来时让横杠排序，面板外面也看得出在干活
  if (e.data.type === 'busy') {
    if (e.data.busy) handle?.setAttribute('data-busy', '1')
    else handle?.removeAttribute('data-busy')
  }
})

chrome.runtime.onMessage.addListener((msg) => {
  // 设置页切了形态，已经打开的页面靠这条广播即时生效，不用挨个刷新
  if (msg?.type === 'side-tabs:mode') {
    if (msg.mode === 'orb') mount()
    else unmount()
  }
  // 工具栏图标和快捷键都走这条，origin 决定面板从哪儿冒出来
  if (msg?.type === 'side-tabs:toggle') {
    if (!host) mount()
    togglePanel(msg.origin === 'center' ? 'center' : 'handle')
  }
  return false
})

// 侧栏模式下这个脚本立即退场，除了一次 storage 读取什么都不做
storage.config.get()
  .then(({ ui }) => {
    // 先夹一道：存的比例可能来自更高的窗口，换到矮窗口会把把手推出视口
    orbTop = clampTop(ui.orbTop * window.innerHeight)
    if (ui.mode === 'orb') mount()
  })
  .catch(() => { /* 扩展上下文失效 */ })
