<div align="center">

<img src="docs/assets/icon.svg" alt="Sift" width="64" height="64" />

# Sift

**AI 标签管家。它不替你排列标签，它替你判断标签。**

Chrome 145+ 已经原生支持垂直标签栏——纵向列表、标签组的展示折叠与 Tab Search 浏览器都已内置。Sift 不跟它抢渲染层，只做原生没有的那一半：**判断这些标签是什么、哪些在摸鱼、哪些又重又没人看、该关掉哪些最划算、关掉的东西去哪儿找回来**。

[![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-6366f1?style=flat-square)](https://developer.chrome.com/docs/extensions/develop/migrate/what-is-mv3)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e?style=flat-square)](https://opensource.org/licenses/MIT)
[![Website](https://img.shields.io/badge/Website-在线介绍页-22d3ee?style=flat-square)](https://michaelooo.github.io/chrome-side-tabs/)
[![Releases](https://img.shields.io/github/v/release/Michaelooo/chrome-side-tabs?style=flat-square&color=818cf8)](https://github.com/Michaelooo/chrome-side-tabs/releases)

[在线介绍页](https://michaelooo.github.io/chrome-side-tabs/) · [两种形态](#两种形态) · [核心功能](#核心功能) · [权限说明](#权限说明) · [开发与安装](#开发与安装) · [致谢](#致谢)

<br />

![Sift Showcase](docs/assets/hero-banner.jpg)

</div>

---

## 两种形态

Chrome 145+ 提供了原生垂直标签栏（右键标签栏 → **以垂直方式显示标签页**）。为避免与原生垂直标签栏重复，设置页提供两种形态按需切换：

| | **侧边栏**（默认） | **页面浮球** |
|---|---|---|
| **适用场景** | 传统水平标签栏 | 已开启 Chrome 原生垂直标签栏 |
| **标签列表** | 扩展侧边栏内渲染 | 交给 Chrome 原生标签栏 |
| **呼出入口** | 工具栏图标打开侧栏 | 快捷键 / 工具栏徽标 / 左边缘线头把手 |
| **核心能力** | 全部能力 | AI 整理分组、智能清理、归档抽屉、AI 助手 |

> 浮球模式下，AI 分组结果直接同步进 Chrome 原生 `tabGroups`（含组名、颜色与折叠状态），在浏览器自己的垂直标签栏里就能看到整理结果，Sift 不画第二份列表。  
> 注：Chrome 未提供检测原生垂直标签栏是否开启的 API，形态需在设置页手动选择。

### 浮球模式的三个入口

面板不常驻，按需召唤：

| 入口 | 定位与交互 |
|---|---|
| **快捷键** | 主入口。任意页面按下即展开：Windows/Linux 默认 `Alt+Shift+T`，macOS 默认 `⌘⇧E`（可在 `chrome://extensions/shortcuts` 自定义，设置页实时展示当前绑定） |
| **工具栏图标徽标** | 提醒入口。未分组标签攒到 8 个以上时图标显示数字角标，点击从左侧展开面板 |
| **左边缘线头把手** | 兜底入口。静止时贴边为 `3×28px` 渐变细线；鼠标靠近感应区渐进探头到 `26×52px`；整理进行中呈流光状态；**支持沿左边缘上下拖动并跨站记住比例位置（`orbTop`）**；开合采用单层阻尼弹簧动效并与明暗主题同步（支持 `prefers-reduced-motion` 减弱动效） |

- 在 `chrome://`、Chrome 应用商店、PDF 阅读器及其他扩展页等禁止注入脚本的页面，按快捷键或点击工具栏图标会打开**独立标签页版面板**作为兜底（窗口宽度自适应，对话栏限宽 `820px`，整页上限 `1080px`）。

---

## 核心功能

### 标签列表与 AI 智能分组
- **纵向标签列表**（侧边栏形态）— 完整替代顶部水平标签栏，支持拖拽整理与多组折叠
- **AI 智能分组** — 接入任意 OpenAI 兼容端点（[DeepSeek](https://www.deepseek.com/)、[OpenAI](https://openai.com/) 等）按**项目 / 任务维度**语义归类（全局上限 8 组，超出并入「其他」）
  - **规则先行**：命中自定义规则的标签直接归组，不消耗 AI Token
  - **历史命名参考**：保留过往分组命名作为参考，避免跨项目工具被旧分组锁死；按住 `Shift` 点击可忽略历史组名重新命名，设置页支持一键清除分组缓存
  - **本地聚类兜底**：未配置或不可用 AI 时，自动按「主域名 + 标题词重叠」聚类
- **来源链路** — 记录 `openerTabId`，按「从哪儿点开」串成树状链路，支持整条链路折叠与批量关闭
- **效率操作** — 键盘导航（`j`/`k` 移动、`x` 关闭、`Enter` 跳转）、`⌘K` 快速搜索、同 URL 重复标签 `×N` 一键合并、就地静音、专注模式（锁定单一分组并折叠休眠其余标签）

### AI 标签助手
侧栏右下角或浮球面板内直接对话，助手实时掌握所有窗口标签的标题、域名、闲置时长、分组归属、重复情况与来源链路：

- **问答 + 操作一体** — 例如「哪些标签在摸鱼」「总结我正在看的页面」「这几个文档讲的是一回事吗」，支持读取真实页面正文而非仅凭标题猜测；模型返回空白内容时自动重试
- **改动预览与逐项勾选** — 只读操作直接执行；涉及归档 / 关闭 / 休眠 / 重载 / 固定 / 静音 / 分组 / 移到新窗口 / 导出书签等改动操作，先展示预览卡片并**逐条列出受影响标签支持单独勾选**，确认后仅执行勾选项
- **整页长截图** — 自动识别实际滚动容器（含 SPA 内部滚动区），逐屏拼接并在超出画布上限时自动降采样
- **性能诊断联动** — 结合性能探针实测的 JS 堆、DOM 节点与图片位图给出关闭或休眠建议（5 分钟内复用已有扫描结果）
- **历史与书签检索** — 需要时再申请可选权限，查完即答；对话历史本地自动保存与滚动清理

### 归档与恢复
- **归档抽屉** — 关闭前先收进归档抽屉，随时搜索、批量恢复或导出 Markdown
- **自动归档与休眠** — 空闲超时自动休眠释放内存；超过设定天数未访问的标签自动归档并关闭
- **刚关闭与会话管理** — 基于 `chrome.sessions` 找回误关标签，支持保存与恢复整套标签布局
- **智能清理** — AI 评估可清理标签并给出理由，默认动作为**归档而非直接关闭**

### 性能账单页
从侧栏底部或浮球面板进入独立性能页，按需注入探针，**不扫描时常驻开销为 0**：

- 实测各标签的 JS 堆、DOM 节点数、解码图片位图、资源体积与 `iframe` 数，并公开展示探针自身主线程耗时
- 按重量分与浪费分排序，按分组与共用渲染进程站点聚合，统计注意力账单（打开后未回访数、平均闲置时长、标签黑洞站点）
- 自动跳过已休眠标签避免唤醒，支持一键将扫描报告交给 AI 助手分析

---

## 权限说明

### 安装即需权限
| 权限 | 用途 |
|---|---|
| `tabs` `tabGroups` | 读取和操作标签页，同步 Chrome 原生标签组 |
| `storage` | 本地保存设置、归档记录、分组缓存与对话历史 |
| `sidePanel` `alarms` `favicon` | 侧边栏展示、定时休眠/归档任务与站点图标 |
| `scripting` + `<all_urls>` | 性能探针注入、整页截图、页面正文读取与浮球面板挂载（侧边栏形态下内容脚本读完设置即退场，不触碰页面内容） |

### 可选权限（按需申请，可随时在设置页收回）
| 权限 | 用途 |
|---|---|
| `history` | 让 AI 助手检索浏览器历史记录 |
| `bookmarks` | 检索书签或将标签导出为书签文件夹 |
| `sessions` | 查看和恢复最近关闭的标签页 |

> **隐私边界**：所有数据仅保存在本地浏览器（API Key 存于 `chrome.storage.local`），除你主动配置的 AI Endpoint 外，不会向任何第三方服务器上传数据。

---

## 技术栈

- **前端框架**：[React 19](https://react.dev/) + [TypeScript](https://www.typescriptlang.org/)
- **构建工具**：[Vite](https://vite.dev/) + [@crxjs/vite-plugin](https://crxjs.dev/vite-plugin)（Chrome Manifest V3）
- **样式引擎**：[Tailwind CSS v4](https://tailwindcss.com/)
- **测试工具**：[Vitest](https://vitest.dev/) + [fast-check](https://fast-check.dev/)
- **浏览器能力**：[Chrome Side Panel API](https://developer.chrome.com/docs/extensions/reference/api/sidePanel) + [Tab Groups API](https://developer.chrome.com/docs/extensions/reference/api/tabGroups)

---

## 开发与安装

```bash
# 1. 克隆仓库并安装依赖
git clone git@github.com:Michaelooo/chrome-side-tabs.git
cd chrome-side-tabs
pnpm install

# 2. 开发模式（支持 HMR 与扩展热重载）
pnpm dev

# 3. 构建生产版本 / 运行测试
pnpm build
pnpm test
```

### 加载到 Chrome
1. 打开 `chrome://extensions/`，开启右上角「**开发者模式**」
2. 点击「**加载已解压的扩展程序**」，选择项目根目录下的 `dist/` 目录
3. 首次使用可在扩展选项页（右键图标 → 选项）选择**界面形态**（侧边栏 / 页面浮球），并在「AI 服务」中填入 API 地址（如 `https://api.deepseek.com`）、API Key 与模型名称
4. 若使用侧边栏形态，可在 `chrome://settings/appearance` 中将侧边栏位置设为「在左侧显示」

---

## 项目结构

```
src/
├── background/              # Service Worker（生命周期、形态同步、角标、休眠与自动归档）
│   ├── service-worker.ts
│   ├── tab-watcher.ts       # 标签监听与来源链路记录
│   ├── badge.ts             # 浮球模式未分组角标
│   ├── suspend-manager.ts   # 自动休眠
│   └── stash-manager.ts     # 自动归档
├── content/
│   └── orb.ts               # 左边缘线头探头与单层阻尼动效宿主（Shadow DOM + iframe）
├── sidepanel/               # 侧边栏主界面与 AI 助手
│   ├── App.tsx
│   ├── Assistant.tsx        # AI 对话与逐项勾选预览卡片（侧栏 / 浮球复用）
│   └── Markdown.tsx
├── orb/                     # 浮球面板与独立兜底页
│   └── ToolsPanel.tsx
├── panels/                  # 共用浮层（智能清理 / 归档抽屉）
├── perf/                    # 独立性能账单页
├── options/                 # 分类设置页
├── lib/                     # AI 分组编排、助手大脑、正文提取、性能探针、归档与存储
├── styles/globals.css
└── types/
```

---

## 已知限制

- **形态切换**：Chrome 暂未提供检测原生垂直标签栏是否开启的 API，形态需手动切换
- **线头把手的页面限制**：`chrome://` 页、Chrome 应用商店、PDF 阅读器与其他扩展页禁止注入内容脚本，按快捷键或点击工具栏图标会自动打开独立标签页版面板作为兜底
- **分屏视图**：Chrome 暂未开放创建拆分视图的扩展 API，仅支持读取状态并在助手内给出手动分屏指引
- **整页截图**：虚拟滚动长列表仅渲染可视区域，无法截取未渲染部分；单次拼接上限为 20 屏
- **来源链路与对话历史**：`openerTabId` 仅对当前会话新开标签有效；截图预览不写入持久化对话历史以控制存储配额

---

## 贡献与许可

欢迎提交 [Issue](https://github.com/Michaelooo/chrome-side-tabs/issues) 与 [Pull Request](https://github.com/Michaelooo/chrome-side-tabs/pulls)！

本项目基于 [MIT License](https://opensource.org/licenses/MIT) 开源。

## 致谢

感谢 [React](https://react.dev/)、[Vite](https://vite.dev/)、[@crxjs/vite-plugin](https://crxjs.dev/vite-plugin)、[Tailwind CSS](https://tailwindcss.com/)、[Vitest](https://vitest.dev/) 与 [fast-check](https://fast-check.dev/) 等优秀开源项目为本扩展提供基础能力支撑。
