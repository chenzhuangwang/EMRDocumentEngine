# @emrde/document-engine

EMR 电子病历文档引擎 —— 框架与平台无关的文档编辑内核。

引擎核心源码零浏览器全局依赖、零框架依赖：平台能力全部经注入的 `EditorHost`
六元组进入（文本测量 / 字体 / 渲染表面 / 视口 / 输入 / 平台）。因此同一份引擎
可以嵌进 React、Vue、Electron、Web Worker 或纯 Node 进程。

此外内置 AI 辅助编排层（`src/engine/ai/`，契约 §12.15）：文本改写 / 字段抽取 /
语义质控的提示词组装、结果校验与落盘编排都在引擎内完成，而 **Provider 由宿主注入**，
引擎自身不做任何网络 I/O。

> 完整的**外部项目集成教程**（React / Vue / 原生 JS / 纯 Node，含手工接线清单与
> 排错表）见仓库 `knowledge/引擎集成指南/`（中英双语）。本文件只给最短上手路径。

## 安装

```bash
npm install <本地路径或 tarball>      # 目前为仓库内分发, 未发布到 registry
```

React 是可选 peer：只用核心与导出层时无需安装 `react`。

## 打包与自验（仓库内）

打包与「仓库外消费方能否导入」的验证脚本随包存放，不再放在仓库根 `scripts/`：

```bash
cd packages/emr-document-engine
npm run pack      # 构建 dist/ 并打包到 packages/emr-document-engine/dist-packages/
npm run verify    # 解到仓库外临时目录，按真实 node_modules 布局跑消费方 smoke
```

在仓库根也可用 `npm run engine:pack` / `npm run engine:verify`（委托到上述包内脚本）。
构建期会临时链接 `frontend/node_modules`（仓库不发 npm workspaces），用完即删。

## 子路径

| 子路径 | 内容 | 能否在无 DOM 环境导入 |
|---|---|---|
| `@emrde/document-engine` | 引擎核心（文档模型 / 命令 / 布局 / 渲染 / 事件 / i18n / 序列化 / AI 编排） | ✅ 可以 |
| `@emrde/document-engine/dom` | 浏览器宿主实现（canvas 表面、IME、剪贴板、IndexedDB 自动保存） | ❌ 需要浏览器 |
| `@emrde/document-engine/react` | React 适配器（`EditorProvider` 与 4 个 hook） | ❌ 需要 React + DOM |
| `@emrde/document-engine/export` | 导出 / 打印特性层（TXT / HTML / 结构化元素 / HL7 CDA / OFD / 打印记录） | ✅ 可以（OFD 需 `fflate`） |

## 用法

### 纯 Node / Worker —— 无 UI 的文档处理

模型的读写完全不需要宿主：`loadDocument` / `serializeDocument` 是纯数据函数。

```ts
import { Editor, loadDocument, serializeDocument } from '@emrde/document-engine'

// 纯数据路径 —— 不需要 EditorHost, 也不碰 DOM
const { doc, pool } = loadDocument(json)
const saved = serializeDocument(doc, pool)

// 需要交互 / 渲染时才构造 Editor, 平台能力由宿主注入
const editor = new Editor(host)
editor.setDocument(doc)
editor.setControlValue(nodeId, '张三')
```

### React

```tsx
import { EditorProvider, useEditorRef, useEditorStoreSnapshot } from '@emrde/document-engine/react'
import { createDomEditorHost } from '@emrde/document-engine/dom'

function App() {
  const ref = useRef<HTMLDivElement>(null)
  return (
    <EditorProvider containerRef={ref} document={doc}>
      <div ref={ref} className="h-full" />
      <MyToolbar />
    </EditorProvider>
  )
}

function MyToolbar() {
  const editor = useEditorRef()
  const dirty = useEditorStoreSnapshot((s) => s.isDirty)
  return <button disabled={!dirty} onClick={() => editor.current?.undo()}>撤销</button>
}
```

`themePreset` 与 `dictionaries` 是受控 prop —— 应用订阅自己的状态后传入，
适配器不假定任何应用级 store。

### Vue —— 引擎本身无需改动

Vue 侧只需做与 React 适配器等价的接线：实现 `EditorHost`，把 `editor.getStore()`
与 `locale` 的订阅桥到 Vue 的响应式系统。

```ts
import { Editor, locale } from '@emrde/document-engine'
import { createDomEditorHost } from '@emrde/document-engine/dom'

const host = createDomEditorHost()
host.surface.mount(el)
host.input.mount(el)
const editor = new Editor(host)
const store = editor.getStore()

const version = ref(0)
store.subscribe(() => { version.value++ })     // 配合 computed 取快照
locale.subscribe(() => editor.refreshForLocale())
```

## AI 辅助

AI 是**功能级注入缝**（与 `setDictionaries` 同模式），不占用 `EditorHost` 槽位：
宿主实现 `AIProvider` 并注入，引擎只负责组装提示词、校验模型输出、以及把采纳的
建议经命令落盘（一次撤销单元）。建议永远先预览、不自动写入；文档在生成后发生
变化会返回 `stale_range` 拒绝落盘；脱敏字段默认不外发；首次外发是否告知由宿主决定。

```ts
import type { AIProvider } from '@emrde/document-engine'

const provider: AIProvider = {
  info: () => ({
    id: 'my-gateway', label: 'My Gateway', network: true,
    capabilities: ['text', 'extract', 'review'],
  }),
  // 宿主侧发请求；引擎不做任何网络 I/O
  complete: async (req) => {
    const res = await fetch('/my-ai', {
      method: 'POST', body: JSON.stringify(req), signal: req.signal,
    })
    return { text: (await res.json()).text }
  },
  // 可选：提供 stream 后文本动作优先流式返回
}

editor.setAIProvider(provider)

const suggestion = await editor.runAITextAction('polish')
if (suggestion.ok) editor.applyAITextSuggestion(suggestion.value)

const extraction = await editor.extractAIFields()          // 只生成建议
if (extraction.ok) editor.applyAIFieldExtraction(extraction.value, undefined, { marriage: '已婚' })

const review = await editor.reviewAIQuality()              // 只读，不写文档
```

## 主题

引擎不发 CSS。`canvasTokens`（画布 28 个 token）由引擎内存持有；宿主主题化走
`PlatformHost.applyTheme`，由实现方决定落成 CSS 变量还是别的形式
（宿主侧实现示例: 仓库内应用把它落成 CSS 变量, 见 `frontend/src/platform/chrome/`）。

## 许可

MPL-2.0。分发的是可读 Source Code Form，未做压缩 / 混淆（见仓库 `IP-POLICY.md` §5）。
