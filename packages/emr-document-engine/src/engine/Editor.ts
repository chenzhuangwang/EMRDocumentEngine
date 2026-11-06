// Copyright (c) 2026 陈庄旺.
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// SPDX-License-Identifier: MPL-2.0

import type { DocumentTree, BaseNode, Paragraph, ImageNode, HeaderFooterConfig, ElementMeta, WatermarkConfig, DocumentMetadata, RevisionMark } from './document/core/DocumentModel'
import { DEFAULT_HEADER_FOOTER_CONFIG } from './document/core/DocumentModel'
import { safeLoadDocument } from './ErrorRecovery'
import { createDocument, createParagraph, createTextNode, extractStyle, uniformTextStyle, createFieldNode, createSeparatorNode, createFootnoteRef, createFootnoteContent } from './document/factory/ElementFormatter'
import { NodePool, buildNodePool } from './document/core/NodePool'
import { serializeDocument } from './document/io/DocumentSerializer'
import { loadDocumentFromObject } from './document/io/DocumentLoader'
import type { FieldType, Table } from './document/core/DocumentModel'
import { Draw } from './render/Draw'
import { particleRegistry } from './render/particles/ParticleRegistry'
import type { EditorHost } from './host/EditorHost'
import { AutoSaveManager } from './AutoSaveManager'
import { AutoCorrectEngine } from './AutoCorrectEngine'
import { PerformanceMetrics } from './PerformanceMetrics'
import { PluginManager } from './plugins/PluginManager'
import type { ToolbarAction } from './plugins/PluginManager'
import { EventBus } from './interaction/EventBus'
import { CommandManager } from './command/CommandManager'
import { InputComposer } from './interaction/IMEHandler'
import { KeyboardHandler } from './interaction/KeyboardHandler'
import { MouseHandler } from './interaction/MouseHandler'
import { FormatPainter } from './format/FormatPainter'
import { scoreControls } from './evaluation/ControlScorer'
import type { ScorableControl, ScoreResult } from './evaluation/ControlScorer'
import { QCEngine } from './qc/QCEngine'
import type { QCResult } from './qc/QCEngine'
import type { ICommand } from './command/ICommand'
import { generateCommandId } from './command/ICommand'
import { InsertTextCommand } from './command/commands/InsertTextCommand'
import { InsertNodesCommand } from './command/commands/InsertNodesCommand'
import { DeleteRangeCommand } from './command/commands/DeleteRangeCommand'
import { FormatTextRangeCommand } from './command/commands/FormatTextCommand'
import { ParagraphStyleCommand } from './command/commands/ParagraphStyleCommand'
import { SetHeaderFooterConfigCommand } from './command/commands/HeaderFooterConfigCommand'
import { MergeParagraphCommand } from './command/commands/MergeParagraphCommand'
import { ClipboardManager } from './command/ClipboardManager'
import { EditorStore } from './state/EditorStore'
import type { EditorRuntimeState, SelectionState, CursorState } from './state/EditorRuntimeState'
import { EditorTheme } from './state/EditorTheme'
import type { ThemePreset } from './state/EditorTheme'
import { FindReplaceEngine } from './FindReplaceEngine'
import type { FindOptions, MatchResult } from './FindReplaceEngine'
import { computeOffsetInItems } from './layout/text/CharWidthHelper'
import { FontManager } from './layout/text/FontManager'
import { TextMeasurer } from './layout/text/TextMeasurer'
import { resolveCellPosition, getCaretScope, resolveParagraphRegion, isPoolRegion, resolveBlockParent } from './state/CaretScope'
import type { CellPosition } from './state/CaretScope'
import { screenToDoc, findPageByDocY, pageCenteringOffset, getTotalDocHeight as docHeightOf } from './layout/table/TableCoordUtil'
import { tableHeaderRowsHeight, TABLE_ROW_GAP } from './layout/core/SLIF'
import { findControlItemAt } from './interaction/ControlHitTest'
import { buildContextSnapshot, resolveRevisionFact } from './context/EditorContext'
import type { EditorContextSnapshot } from './context/EditorContext'
import { insertRow, insertRowBefore, deleteRow, insertColumn, insertColumnBefore, deleteColumn, resizeColumn, getCellGridPosition, buildCellGrid, normalizeRange, mergeAdjacentCells, mergeRange, splitCell } from './document/table/TableOps'
import type { CellRange } from './document/table/TableOps'
import {
  collectTextNodeIds, collectSelectionSegments,
  paragraphTextLength, findFirstTextNodeInRange,
  selectionSpine, regionSpine,
  bodyBlockSpine, bodyParagraphSpine, bodyParagraphCount,
  initialCursorParaPath, sectionTreeOf, sectionOf,
} from './document/selection/SelectionCollector'
import type { SectionTreeEntry } from './document/selection/SelectionCollector'
import type { FormatRange } from './document/selection/SelectionCollector'
import {
  ensureHfArray, hfParagraphsForPage, hfContainers, resolveHfParagraphLocation, resolveVariantForPage,
} from './document/core/HeaderFooterRegions'
import {
  InsertInlineNodeCommand, InsertBlockCommand, InsertFootnoteCommand,
  CreateCommentCommand, AddCommentReplyCommand, DeleteCommentCommand,
  DeleteCommentReplyCommand, ResolveCommentCommand,
  SetPageSetupCommand, TableStructureCommand, EnsureHeaderFooterParagraphCommand,
  EnsureBodyParagraphCommand, InsertEmptyParagraphAtCommand, RemoveNodesCommand, MoveBlockCommand,
  InsertSectionCommand, UpdateSectionCommand,
} from './command/commands/StructuralCommands'
import { commentContains, commentExcerpt, commentSegments } from './document/comment/CommentRanges'
import type { InsertSectionOpts } from './command/commands/StructuralCommands'
import { AppendTableRowCommand } from './command/commands/AppendTableRowCommand'
import { SetTableGrowableCommand } from './command/commands/SetTableGrowableCommand'
import { InsertImageCommand } from './command/commands/InsertImageCommand'
import { ReplaceTextCommand } from './command/commands/ReplaceTextCommand'
import type { ReplaceRejection } from './command/commands/ReplaceTextCommand'
import { RemoveControlCommand } from './command/commands/RemoveControlCommand'
import { InsertControlCommand } from './command/commands/InsertControlCommand'
import { UpdateControlDefinitionCommand } from './command/commands/UpdateControlDefinitionCommand'
import { UpdateControlElementCommand, elementEquals, definitionEquals } from './command/commands/UpdateControlElementCommand'
import { UpdateDocumentPropertiesCommand } from './command/commands/UpdateDocumentPropertiesCommand'
import { UpdateDocumentTitleCommand } from './command/commands/UpdateDocumentTitleCommand'
import { TemplateDefinitionStore } from './template/TemplateDefinition'
import type { TemplateDefinition, ControlType } from './template/TemplateDefinition'
import type { PresentationStyleStore } from './render/presentation/PresentationStyle'
import type { DictionaryProvider } from './document/control/Dictionary'
import type { RevisionContext, RevisionUser, RevisionListEntry } from './revision/Revision'
import { RevisionDecisionCommand } from './command/commands/RevisionDecisionCommand'
import type { RevisionDecision, RevisionTarget } from './command/commands/RevisionDecisionCommand'
import { locale } from './i18n/index'
import { NodeType } from './document/core/DocumentModel'
import type { ControlValue, ElementEnumOption, SmartTextNode, CommentThread } from './document/core/DocumentModel'
import { SetControlValueCommand } from './command/commands/SetControlValueCommand'
import { SetBoundValuesCommand } from './command/commands/SetBoundValuesCommand'
import type { BoundWriteEntry, BoundValuesWriteResult } from './command/commands/SetBoundValuesCommand'
import { boundControlProjectionOf } from './document/control/ControlProjection'
import type { BoundValues } from './document/control/ControlProjection'
import { missingRequiredOf } from './document/control/CompletenessGate'
import type { CompletenessResult } from './document/control/CompletenessGate'
import { ComputedValues } from './evaluation/ComputedValues'
import type { CalcFunction, CalcResult } from './evaluation/ExpressionEngine'
import { validateControlValue, isControlValueEmpty } from './document/control/ControlValue'
import type { ControlValueValidationResult, ControlValuePermissions } from './document/control/ControlValue'
import { AIAssistant } from './ai/AIAssistant'
import type {
  AIAction, AIAvailability, AIExtractOptions, AIFieldApplyResult, AIFieldExtraction,
  AIFieldOverrides, AIProvider, AIQualityReview, AIResult, AIReviewOptions,
  AITextAction, AITextApplyResult, AITextPreview, AITextRunOptions, AITextSuggestion,
} from './ai/AITypes'

/**
 * 比较两份 DocumentMetadata 是否语义相等 (键序无关; keywords 数组有序)。
 * 供 applyDocumentProperties 判定「无变化」时跳过命令 (契约 §7.8: 无变化不产生命令)。
 */
function metadataEquals(a: DocumentMetadata | undefined, b: DocumentMetadata | undefined): boolean {
  const ka = a ? Object.keys(a).sort() : []
  const kb = b ? Object.keys(b).sort() : []
  if (ka.length !== kb.length) return false
  for (let i = 0; i < ka.length; i++) {
    if (ka[i] !== kb[i]) return false
    const k = ka[i] as keyof DocumentMetadata
    const av = a?.[k]
    const bv = b?.[k]
    if (Array.isArray(av) || Array.isArray(bv)) {
      if (!Array.isArray(av) || !Array.isArray(bv) || av.length !== bv.length) return false
      for (let j = 0; j < av.length; j++) if (av[j] !== bv[j]) return false
    } else if (av !== bv) return false
  }
  return true
}

/**
 * 控件运行时快照 (契约 §12.6) — 供 React runtime overlay 一次性读取
 * 某 smarttext 控件的全部渲染/交互所需投影, 避免 overlay 直接触碰
 * DocumentModel / NodePool / TemplateDefinition 内部结构 (边界不越界)。
 *
 * 投影字段正交 (契约 §12.1): controlType/dataType/showType/enums 各读
 * 各层, 不做反向推导。controlType 缺失 (旧文档) 时保留 undefined,
 * 由表现层按 (dataType/enums) 落一个「仅表现」的 fallback —— 不写回语义层。
 */
export interface ControlSnapshot {
  nodeId: string
  /** 占位符 (未填显示形式, SmartTextNode.text) */
  placeholder: string
  /** 运行时值 (undefined = 未填, 规范空态 §12.6.1) */
  value: ControlValue | undefined
  /** widget 形态 (TemplateDefinition.controlType, 插入或配置弹框写定, 旧文档可缺省) */
  controlType: ControlType | undefined
  /** 数据取值类型 (ElementFormat.dataType) */
  dataType: 'S1' | 'S2' | 'S3' | 'N' | 'D' | 'DT' | undefined
  /** 展示形态 (ElementFormat.showType) */
  showType: 'AN' | 'N' | undefined
  /** 解析后的枚举候选 (inline enums 优先, 否则外部字典候选 §12.6 VR-7) */
  options: readonly ElementEnumOption[] | undefined
  /** 是否多选 (inline enums.multiple === true; 字典无 multiple 恒为单选) */
  multiple: boolean
  /** 枚举是否允许手输自定义值 (inline enums.editable) */
  enumEditable: boolean | undefined
  /** 是否可写 (§12.6.3 layer B: TemplateDefinition.editable !== false 且 ElementMeta.readonly !== true) */
  writable: boolean
  /** 多行文本最小行数 (format.minRows) */
  minRows: number | undefined
  /** 数值精度 (format.scale) */
  scale: number | undefined
  /** 字符串长度约束 (format.minLength/maxLength) */
  minLength: number | undefined
  maxLength: number | undefined
  /** 是否隐私脱敏 (Canvas 掩码时 overlay 不得泄露明文 §12.6 隐私) */
  masked: boolean
  /** 控件旁标签 / 悬浮提示 (TemplateDefinition) */
  label: string | undefined
  tips: string | undefined
}

/** Editor: 引擎编排器 (架构 §3, v20.34) */
/** 表外光标 (契约 §31.3.1): 块边缘的 transient 插入点, 不属于 CursorState */
export interface BlockCaret {
  blockId: string
  side: 'before' | 'after'
}

/**
 * 行尾光标 (契约 §31.3.1): 点击表格行右侧时的**绘制位置** —— Word 的行尾标记
 * 画在行右边界之外; 文本插入点仍在末格段尾。不属于 CursorState, 不序列化。
 * top/height 用页面局部坐标 (与 SLIF item.y 同一坐标系), 页面重排后由清除兜底。
 */
export interface RowEndCaret {
  tableId: string
  pageIndex: number
  top: number
  height: number
  /** 模型行下标 (跨页片段也取真实行号; Enter 分行/插行按它判定) */
  rowIndex: number
}

/** 块在页面内的竖直边界 (块间空白落点用) */
interface BlockBound {
  blockId: string
  type: string
  top: number
  bottom: number
}

export class Editor {
  private detachContainer: () => void
  private detachGlobal: () => void
  private doc: DocumentTree
  private pool: NodePool
  private draw: Draw
  private eventBus: EventBus
  private commandManager: CommandManager
  private store: EditorStore
  private inputComposer: InputComposer
  private keyboardHandler: KeyboardHandler
  private mouseHandler: MouseHandler
  private formatPainter: FormatPainter
  /** AI 辅助编排 (契约 §12.15) —— provider 由宿主注入, 建议经命令落盘 */
  private readonly ai: AIAssistant
  private clipboard: ClipboardManager
  private findReplace: FindReplaceEngine
  private autoSave: AutoSaveManager
  private autoCorrect: AutoCorrectEngine
  private perfMetrics: PerformanceMetrics
  private pluginManager: PluginManager
  /** 引擎画布主题 (v6.1) — 持有 28 token × 4 预设; Draw 在 render() 入口拍快照读 */
  private theme: EditorTheme
  /** 医学文书质控引擎 (契约 §12.2 特征隔离) — 由 Editor.runQC() 驱动 */
  private qcEngine: QCEngine
  private readonly host: EditorHost
  private readonly fontManager: FontManager
  private readonly measurer: TextMeasurer
  // 表格单元格选择
  private _selectedTableId: string | null = null
  private _selectedCellRow = -1
  private _selectedCellCol = -1
  // 单元格框选范围 (网格坐标)
  private _cellRange: CellRange | null = null
  /** Ctrl+A 全选整篇文档 (块级选择, transient; 契约 §31.3.1) */
  private documentSelected = false
  /** 表外光标 (transient, 不是 paragraphPath 的形态; 契约 §31.3.1) */
  private blockCaret: BlockCaret | null = null
  /** 行尾光标绘制位置 (transient; 契约 §31.3.1) */
  private rowEndCaret: RowEndCaret | null = null
  private listeners: EditorListener[] = []
  // 模板设计期属性 (契约 §12.1) + 表现层样式 (契约 §2.2) — per-editor 实例状态 (§7.6)
  private templateDefinitions: TemplateDefinitionStore | null = null
  private presentationStyles: PresentationStyleStore | null = null
  private dictionaries: DictionaryProvider | null = null

  // ---- 修订留痕 (契约 §12.13) ----
  /**
   * 修订追踪开关 — **运行时状态**, 不随文档序列化。
   * 关闭时文本命令的行为与旧版本逐字一致 (不产生任何标记)。
   */
  private trackChanges = false
  /** 当前修订者 — 运行时状态; 未设置时留痕仍记录但无作者 */
  private currentUser: RevisionUser | null = null

  /** 当前选中的批注线程 — 运行时视图态, 不序列化 (契约 §12.14) */
  private activeCommentThreadId: string | null = null

  // ---- 计算式引擎 (契约 §12.12) ----
  /**
   * 计算值集合 —— **per-editor 派生状态**, 不随文档序列化。本类即 §12.12.7 说的
   * "持有 set 的一方": 时钟由它读 (`now: () => new Date()`), 而 `evaluation/`
   * 内一次钟都不读 (静态闸门守)。
   *
   * 在构造函数里**建好就交给 Draw**(见构造函数), 不是惰性等到某个读 API 被调用 ——
   * 惰性意味着"没人调 getComputedDisplay 的宿主"整套公式静默不生效。
   */
  private readonly computedValues: ComputedValues
  /** 键索引快照 —— 重建判据见 ensureComputedValuesSynced */
  private cvIds: string[] = []
  private cvKeyOf = new Map<string, string>()
  private cvNodesByKey = new Map<string, string[]>()
  /** 上次同步时的池/定义表**身份** (见 ensureComputedValuesSynced: 计数器会撞号) */
  private cvPool: NodePool | null = null
  private cvDefs: TemplateDefinitionStore | null = null
  private cvStructureVersion = -1
  private cvDefinitionVersion = -1
  /**
   * 键索引待重建 (element 改名 = 绑定键改名)。
   *
   * 由 **`document:changed` 的失效范围**置位 (见 commitDocumentChange): 元素影响
   * 布局与渲染, 故任何改元素的命令都必须声明 `flowbody`/`full` ——
   * `UpdateControlElementCommand` 正是如此, 它的 undo/redo 也走同一条通道。
   * 用这条既有的、命令自己声明的信号, 就不必在每个改元素的地方手工补一次计数
   * (漏一个就静默改不到, 而症状是"公式找不到键")。
   */
  private cvKeyIndexStale = true
  /** 集成方注册的纯函数 (§12.12.2) —— 同一张表被 set 读走, 故只建一次 */
  private readonly calcFunctions = new Map<string, CalcFunction>()
  private _clickToFocus: (e: MouseEvent) => void
  private _onWindowFocus: () => void
  private _onVisibilityChange: () => void

  constructor(host: EditorHost, doc?: DocumentTree, theme?: EditorTheme) {
    this.host = host
    // 主题 override 优先; 默认自构造 (新 EditorTheme(host))
    this.theme = theme ?? new EditorTheme(host)
    this.fontManager = new FontManager(host)
    this.measurer = new TextMeasurer(host, this.fontManager)
    // 创建默认空文档
    if (!doc) {
      const d = createDocument(locale.t('doc.untitled'))
      const para = createParagraph()
      d.body.children = [para.id]
      doc = d
      const allNodes = new Map<string, BaseNode>()
      allNodes.set(d.id, d as unknown as BaseNode)
      allNodes.set(para.id, para)
      this.doc = doc
      this.pool = buildNodePool(allNodes, { body: d.id })
    } else {
      this.doc = doc
      this.pool = loadDocumentFromObject(doc).pool
    }

    this.eventBus = new EventBus()
    // 把 eventBus 注入主题 —— 后续 setTheme 同步发 'canvas-theme:changed'
    this.theme.attachEventBus(this.eventBus)
    // 计算值集合 (契约 §12.12.6/§12.12.7): 在这里建, 随即交给 Draw。deps 全是闭包
    // (惰性读 pool/store), 故此刻建是安全的; 时钟 (now) 由**本类**读, 不在
    // evaluation/ 里 (那里有静态闸门)。
    this.computedValues = new ComputedValues({
      nodeIds: () => this.cvIds,
      keyOf: (id) => this.cvKeyOf.get(id) ?? '',
      formulaOf: (id) => this.templateDefinitions?.get(id)?.formula,
      nodesFor: (key) => this.cvNodesByKey.get(key) ?? [],
      valueOf: (id) => (this.pool.nodes.get(id) as SmartTextNode | undefined)?.value,
      // 值版本兜底 (§12.12.6): 写值的路径不止一条, 漏一个调用方就会静默沿用
      // 旧的计算值 —— 节点版本由池在 updateNode 时自增, 不需要写入方配合
      versionOf: (id) => this.pool.getNodeVersion(id),
      // 时钟由**本类**读 —— 它在引擎根, `evaluation/` 之外 (§12.12.7)
      now: () => new Date(),
      functions: this.calcFunctions,
    })
    this.draw = new Draw(host, this.eventBus, this.measurer, this.doc, this.theme, this.computedValues)
    this.store = new EditorStore(this.doc)
    // 光标/选区移动后实时同步段落/文本样式投影 (工具栏联动), 单一 choke point。
    // 同时通知 UI 一条独立的 selectionChange (契约 §12.14: 文档→面板反选批注) ——
    // 鼠标/键盘是直接写 EditorStore 的, 不经过 eventBus 的 state:changed。
    this.store.onCursorOrSelectionChange(() => {
      this.syncStyleProjections()
      this.notifyListeners('selectionChange')
    })
    this.inputComposer = new InputComposer(host)
    this.keyboardHandler = new KeyboardHandler(this, host)
    this.mouseHandler = new MouseHandler(this, host, this.measurer)
    this.formatPainter = new FormatPainter(this, host)
    this.ai = new AIAssistant(this)
    this.clipboard = new ClipboardManager(host.platform.clipboard)
    this.findReplace = new FindReplaceEngine()
    this.autoSave = new AutoSaveManager(doc.id, doc.title || locale.t('doc.untitled'), () => this.getSerializedDocument(), host.platform.storage)
    this.autoCorrect = new AutoCorrectEngine()
    this.perfMetrics = new PerformanceMetrics(host)
    // 粒子桥: 插件注册的自定义粒子落到渲染层注册表 (同名已存在则跳过, 不覆盖内置)
    this.pluginManager = new PluginManager((particle) => {
      if (!particleRegistry.has(particle.type)) particleRegistry.register(particle)
    })
    this.qcEngine = new QCEngine()
    // 自动保存: 保存状态同步到 EditorStore
    this.autoSave.onSave((type) => {
      if (type === 'saving') this.store.setSaveStatus('saving')
      else if (type === 'saved') this.store.setSaveStatus('saved')
      else if (type === 'error') this.store.setSaveStatus('error')
    })
    // 初始化持久化存储 (异步, 不阻塞构造函数)
    this.autoSave.init().catch(err => console.warn('[AutoSave] storage init failed:', err))
    this.commandManager = new CommandManager(
      this.eventBus,
      () => this.doc,
      () => this.pool,
      () => this.templateDefinitions ?? undefined,
      () => this.dictionaries ?? undefined,
      // 插件命令钩子 (契约 §12) — 惰性解析: pluginManager 在构造后段才建立
      () => this.pluginManager?.getHook(),
      // 修订上下文 (契约 §12.13) — 每次执行取一次, 故 at 是"这次执行的时刻"
      () => this.revisionContext(),
    )

    // 状态变更 → 仅更新 Store, 不渲染
    // 渲染统一由 document:changed 在 recomputeLayout 后触发
    // 确保 render() 始终使用最新的 SLIF 布局 + 最新的光标状态
    this.eventBus.on('state:changed', (patch) => {
      if (patch.cursor) this.store.updateRuntime({ cursor: { ...this.store.state.runtime.cursor, ...patch.cursor, visible: true } })
      if (patch.selection) this.store.updateRuntime({ selection: { ...this.store.state.runtime.selection, ...patch.selection } })
      this.store.setDirty(true)
      // 光标/选区变化 → 通知 UI (契约 §12.14: 文档→面板反选批注)。
      // 该事件此前只有类型、从未 emit; contentChange 之外单独一条, 避免
      // UI 为了跟随光标而重跑字数/大纲等昂贵投影。
      if (patch.cursor || patch.selection) this.notifyListeners('selectionChange')
      // 同步撤销/重做投影 — 事务 (beginMacro/endMacro) 的 endMacro 会在 macro 入栈后
      // 补发 state:changed, 因子命令在事务内已各自 emit 而当时 macro 尚未入栈, 导致
      // history 深度滞后; 此处统一兜底同步, 保证 store.history 反映真实栈深 (RULE 9)。
      this.syncHistoryState()
    })

    // document:changed → 重布局 + 重绘 + 自动保存标记 + 工具栏同步 (唯一渲染入口)
    this.eventBus.on('document:changed', (payload: { invalidation: import('./command/ICommand').InvalidationScope }) => {
      this.commitDocumentChange(payload.invalidation)
    })

    // render:request (undo/redo 等) → 使用当前的 pool 和 state
    this.eventBus.on('render:request', () => {
      this.relayout()
      this.draw.render(this.pool, this.store.state.runtime)
      this.syncHistoryState()
      this.syncUiProjections()
    })

    // ---- 插件观察通道 ----
    // 把 EventBus 事件转给插件钩子。这是这两个事件**唯一**的消费者: 插件拿不到
    // EventBus (PluginContext 不暴露它), 也拿不到 EditorStore (那是 UI 的读取投影)。
    // 在此之前 cursor:moved / scale:changed 是 emit 了没人听的空通道。
    this.eventBus.on('cursor:moved', (cursor) => {
      this.pluginManager.getHook().emitCursorMoved(cursor)
    })
    this.eventBus.on('scale:changed', (scale) => {
      this.pluginManager.getHook().emitScaleChanged(scale)
    })

    // ---- 初始化 ----

    // IME 输入法: compositionstart → 更新候选窗位置
    this.inputComposer.onCompositionStart(() => {
      const rect = this.draw.getCaretClientRect(this.pool, this.store.state.runtime)
      if (rect) this.inputComposer.updateCursorRect(rect)
    })

    // IME 输入法: compositionupdate → 跟随光标移动
    this.inputComposer.onCompositionUpdate((_text) => {
      const rect = this.draw.getCaretClientRect(this.pool, this.store.state.runtime)
      if (rect) this.inputComposer.updateCursorRect(rect)
    })
    this.inputComposer.onCompositionEnd((text) => {
      let cursor = this.store.state.runtime.cursor
      // 空文档 → 自动创建段落 (与 KeyboardHandler 保持一致, 经 Command RULE 4)
      if (cursor.paragraphPath.length === 0) {
        this.commandManager.execute(new EnsureBodyParagraphCommand(generateCommandId(), Date.now(), 'user'))
        cursor = this.store.state.runtime.cursor
      }
      // 获取光标处文本样式 (段尾回退到末尾节点)
      let activeStyle: import('./document/core/DocumentModel').TextStyle | undefined
      const resolved = this.pool.resolveCharOffset(cursor.paragraphPath[cursor.paragraphPath.length - 1], cursor.offset)
      if (resolved) {
        const tn = this.pool.nodes.get(resolved.textNodeId) as unknown as Record<string, unknown> | undefined
        if (tn) activeStyle = extractStyle(tn as unknown as import('./document/core/DocumentModel').TextNode)
      } else {
        const paraId = cursor.paragraphPath[cursor.paragraphPath.length - 1]
        const para = this.pool.nodes.get(paraId) as { children?: readonly string[] } | undefined
        if (para?.children) {
          for (let i = para.children.length - 1; i >= 0; i--) {
            const n = this.pool.nodes.get(para.children[i]) as { type?: string } | undefined
            if (n?.type === 'text') { activeStyle = extractStyle(n as unknown as import('./document/core/DocumentModel').TextNode); break }
          }
        }
      }

      const cmd = new InsertTextCommand(
        generateCommandId(), Date.now(), 'user',
        cursor.paragraphPath, cursor.offset, text, activeStyle,
      )
      this.commandManager.execute(cmd)

      // 自动更正检查 (R43): IME 输入后检测光标前文本是否需要替换
      this.applyAutoCorrect(cursor.paragraphPath)
    })

    // 初始布局 + 首帧渲染
    this.relayout()

    // 初始化光标 — 必须在 render() 之前, 确保首帧即绘制光标
    this.store.setCursor({ paragraphPath: initialCursorParaPath(this.doc, this.pool), offset: 0, visible: true })

    this.draw.render(this.pool, this.store.state.runtime)

    // 启动光标闪烁 — 首次渲染后, 光标已在 interact 层绘制
    this.draw.renderer.setRenderCallback(() => {
      this.draw.render(this.pool, this.store.state.runtime)
    })
    this.draw.renderer.startCursorBlink(this.store.state.runtime)

    // 演示插件 (验证 PluginManager 系统) —— register 内部完成 install → enable。
    //
    // 它同时是插件**观察通道**的活样板: 一条通道只注册不消费, 就没人知道它通不通。
    // `enabled` 此前是写死的 true、从没被真正切换过, 所以 disable 的"不响应"语义
    // 一直没被验证 —— 这里做成真字段。
    const demoEnabled = { value: true }
    this.pluginManager.register({
      id: 'emr.demo',
      name: 'Demo Plugin',
      version: '1.0.0',
      get enabled() { return demoEnabled.value },
      install: (ctx) => {
        // 缩放低频, 适合打日志演示
        ctx.onScaleChanged((scale) => {
          console.debug(`[Plugin:demo] 缩放 → ${Math.round(scale * 100)}%`)
        })
        // 光标每次移动都会来一条, 打日志会淹掉控制台 —— 只记录, 不输出。
        // 真实插件可据此做自动补全 / 上下文提示。
        ctx.onCursorMoved(() => { /* 观察即可 */ })
      },
      enable: () => { demoEnabled.value = true; console.debug('[Plugin:demo] enabled') },
      disable: () => { demoEnabled.value = false; console.debug('[Plugin:demo] disabled') },
      destroy: () => { console.debug('[Plugin:demo] destroyed') },
    })

    // 点击容器 → 命中检测 + 更新光标 + 聚焦
    // 若刚结束拖拽则跳过, 避免覆盖选区
    this._clickToFocus = (e: MouseEvent) => {
      this.inputComposer.focus()
      if (this.mouseHandler.wasDragging()) return
      this.handleClick(e)
    }
    // 容器事件: click (聚焦+命中) + mouseup (格式刷, 优于 click 因先触发)
    this.detachContainer = this.host.input.attachContainer({
      click: this._clickToFocus,
      mouseup: this.formatPainter.onMouseUp,
    })

    // 外部剪贴板同步: 用户切到外部应用复制后回到编辑器,
    // 焦点/可见性变化时读取系统剪贴板, 覆盖内存里的旧数据。
    this._onWindowFocus = () => { this.syncExternalClipboard() }
    this._onVisibilityChange = () => {
      if (this.host.input.isVisible()) this.syncExternalClipboard()
    }
    this.detachGlobal = this.host.input.attachGlobal({
      focus: this._onWindowFocus,
      visibilitychange: this._onVisibilityChange,
    })

    this.notifyListeners('ready')
  }

  /** 获取文档总高度 (CSS pixels, 供滚动 spacer 使用) — 含分页间隙 */
  /**
   * 文档总高度 (含分页间隙) —— 委托 TableCoordUtil.getTotalDocHeight。
   *
   * 此方法原先**内联重写了同一个公式**, 而 LayeredRenderer 用的是共享工具 ——
   * 两份实现会各自漂移。现在单一来源 (工具函数)。
   */
  getTotalDocHeight(): number {
    const pages = this.draw.getPages()
    if (pages.length === 0) return 0
    return docHeightOf(pages, this.draw.getPageVerticalGap())
  }

  /** 外部滚动同步 → 反偏移画布 + 更新 scrollY + 重渲染 */
  syncScrollPosition(scrollTop: number): void {
    const coord = this.draw.getCoordinateSystem()
    // 容器 CSS 像素 → 文档坐标: scrollY = scrollTop / scale
    const docScrollY = scrollTop / coord.transform.scale
    if (docScrollY !== coord.transform.scrollY) {
      coord.update({ scrollY: docScrollY })
      this.draw.renderer.fixCanvasScrollOffset(scrollTop)
      this.draw.render(this.pool, this.store.state.runtime)
    }
  }

  /**
   * 固定文档变更流水线 — 所有文档变动的唯一渲染入口 (v20.35)
   *
   * 强制顺序:
   *   1. 重布局 (全量/增量) → 更新嵌套 SLIF 树
   *   2. HitTestIndex 全量重建 (recomputeLayout 内部)
   *   3. 渲染 (含光标)
   *   4. 自动保存标记
   *   5. 工具栏/状态栏同步 (notifyListeners 'contentChange')
   */
  private commitDocumentChange(invalidation: import('./command/ICommand').InvalidationScope): void {
    // 文档变更 → 行尾光标所依赖的行几何可能已变 (契约 §31.3.1)
    this.rowEndCaret = null
    this.draw.rowEndCaret = null
    // 文档内容/结构变了 → 批注渲染计划的段落偏移表必须重算 (契约 §12.14)。
    // 不是每帧重算: 光标移动不经过这里, 只有真正的文档变更才失效。
    this.draw.invalidateCommentPlan()
    // 键索引失效 (契约 §12.12.6): 语义层 (element) 变更 = 绑定键改名, 而它既不动
    // 结构 (pool.structureVersion) 也不动公式 (templateDefinitions.version)。
    // 判据借**命令自己声明的失效范围**: 元素影响布局与渲染, 故任何改元素的命令都
    // 必须声明 flowbody/full (UpdateControlElementCommand 正是如此, 它的 undo/redo
    // 也经这条通道) —— 于是不必在每个改元素的地方手工补一次计数; 那种做法漏一个
    // 就静默改不到, 症状是"公式找不到键"。输入 (InsertTextCommand) 声明 paragraph,
    // 故不在此列, 击键仍然只花几次比较。
    // 注意**放在 'none' 早退之前**: 判据是失效范围本身, 与后续走哪条渲染路径无关。
    if (invalidation === 'flowbody' || invalidation === 'full') this.cvKeyIndexStale = true

    // 主题切换走 'none' 早退 (v6.1): 不重布局, 只重绘
    // 但 store.documentTitle 投影 + contentChange 通知仍走 (UpdateDocumentTitleCommand 等
    // 合法 'none' 路径仍需同步 UI)
    if (invalidation === 'none') {
      const state = this.store?.state?.runtime
      if (!this.pool || !state) {
        // 主题切换无 pool 也得能 render —— 但仍需 store 投影同步
        this.store.setDocumentTitle(this.doc.title)
        this.notifyListeners('contentChange', this.doc)
        return
      }
      this.draw.render(this.pool, state)
      this.store.setDocumentTitle(this.doc.title)
      this.notifyListeners('contentChange', this.doc)
      return
    }
    const t0 = performance.now()
    this.recomputeLayout(invalidation)
    const t1 = performance.now()
    const cursor = this.store.state.runtime.cursor
    console.debug(
      `[Editor] document:changed(${invalidation}) → recomputeLayout ${(t1 - t0).toFixed(1)}ms, ` +
      `cursor=(${cursor.paragraphPath.join('/')}, offset=${cursor.offset}), ` +
      `bodyBlocks=[${bodyBlockSpine(this.doc, this.pool).join(',')}]`
    )
    this.perfMetrics.recordLayout(t1 - t0)
    this.draw.render(this.pool, this.store.state.runtime)
    this.autoSave.markDirty()
    this.syncHistoryState()
    this.store.setDocumentTitle(this.doc.title)
    this.notifyListeners('contentChange', this.doc)
  }

  /**
   * 切换画布主题 (v6.1 公共 API) —— 同步写内存 token + 落 CSS 变量,
   * 同步发 `document:changed(invalidation: 'none')` 触发 Draw 重绘。
   *
   * 不入 undo 栈、不 markDirty (主题非文档内容)。
   *
   * @returns 是否真的变更 (非法 preset / 同值 → false)
   */
  setTheme(preset: ThemePreset): boolean {
    const changed = this.theme.setTheme(preset)
    if (!changed) return false
    this.eventBus.emit('document:changed', { invalidation: 'none', dirtyNodeIds: [] })
    return true
  }

  /** 当前画布主题 (v6.1) */
  getTheme(): ThemePreset { return this.theme.preset }

  /**
   * 语言变更后刷新画布 (v6.2 公共 API)。
   *
   * 为什么**必须重排**而不是只重绘: 域代码的日期/时间文本随语言变格式
   * (zh-CN '2026/9/22' vs en-US '9/22/2026'), 文字宽度随之变 —— 只重绘会
   * 让域后的文字重叠或拖出空白。走 `relayout()` (含插件 before/afterLayout
   * 钩子) 而非直接 `recomputeLayout`, 与 undo/redo 的重排同源。
   *
   * 不入 undo 栈、不 markDirty、不动 history —— 语言非文档内容 (同 setTheme)。
   * 复用既有的 `render:request` 语义不合适: 那条路**不通知 UI**, 而 QC 结果
   * 与字数统计里的文案也随语言变, 需要 contentChange 让 React 侧重跑。
   */
  refreshForLocale(): void {
    this.relayout()
    this.draw.render(this.pool, this.store.state.runtime)
    this.notifyListeners('contentChange', this.doc)
  }

  /**
   * 同步撤销/重做栈深度到 EditorStore.runtime.history (canonical owner, §7.2)。
   * 在 document:changed (执行命令) 与 render:request (undo/redo) 后调用。
   */
  private syncHistoryState(): void {
    this.store.updateRuntime({
      history: {
        canUndo: this.commandManager.canUndo(),
        canRedo: this.commandManager.canRedo(),
        undoDepth: this.commandManager.undoStack.getUndoDepth(),
        redoDepth: this.commandManager.undoStack.getRedoDepth(),
      },
    })
  }

  /**
   * 同步 UI 投影到 EditorStore — 文档/光标/选区变化后调用。
   *
   * paragraphStyle / textStyle / headerFooterConfig 的 canonical owner 是 DocumentTree,
   * EditorStore 仅保存 UI 读取投影 (见 EditorStoreState 字段注释)。因 Editor.setDocument
   * 不更新 store.document, 这些投影必须由 Editor 显式同步。
   */
  private syncUiProjections(): void {
    this.syncStyleProjections()
    this.store.setHeaderFooterConfig(this.getHeaderFooterConfig())
  }

  /** 同步段落/文本样式投影 — 文档/光标/选区变化后调用 (工具栏联动) */
  private syncStyleProjections(): void {
    this.store.setParagraphStyle(this.getParagraphStyle())
    this.store.setTextStyle(this.getTextStyle())
  }

  /** 点击命中检测 → 更新光标到点击位置 */
  private handleClick(e: MouseEvent): void {
    // 页眉页脚编辑模式下, 光标定位已在 MouseHandler.onMouseDown 中完成,
    // 此处不再重复处理 (避免 hitTestIndex 在 body items 中误命中)
    if (this.draw.isHeaderFooterEditActive()) return

    // 格式刷激活时: 点击 = 应用格式到目标段落 (TASK-472)
    if (this.formatPainter.isActive) {
      this.formatPainter.applyToClickTarget(e)
      return
    }

    const hit = this.resolveMouseHit(e)
    if (!hit) return
    const { nodeId, docX, docY, page } = hit

    // 点击即退出块级选择/表外光标/行尾光标 (契约 §31.3.1); 若下面重新建立, 以新值为准
    this.documentSelected = false
    this.draw.documentSelected = false
    this.blockCaret = null
    this.draw.blockCaret = null
    this.rowEndCaret = null
    this.draw.rowEndCaret = null

    if (nodeId) {
      // 表格命中 + 点在该表右侧 → 行尾落光标 (hitTest 的行尾扩展会把右侧空白
      // 也算到表格上, 故这里先于 findParagraphContaining 处理; 契约 §31.3.1)
      const node = this.pool.nodes.get(nodeId)
      if (!(node?.type === NodeType.TABLE && this.applyTableRowSideCaret(page, docX, docY))) {
        const para = this.findParagraphContaining(nodeId)
        if (para) {
          const offset = this.computeOffsetAtX(para, docX, docY, page)
          this.store.setCursor({ paragraphPath: [this.doc.id, para.id], offset, visible: true })
        }
      }
    } else if (!this.applyTableRowSideCaret(page, docX, docY)) {
      // 块间空白: 有相邻段落 → 落段尾/段首; 没有 → 表外光标 (不插节点)
      const gap = this.resolveBlockGap(page, docY)
      if (!gap || !this.applyGapCaret(gap)) {
        // 未命中 → 判断点击位置相对于内容的位置
        const lastItemBottom = this.getPageContentBottom(page)
        const firstItemTop = this.getPageContentTop(page)

        if (lastItemBottom >= 0 && docY > lastItemBottom) {
          // 点击在所有内容下方 → 光标移到最后一个段落末尾
          const lastParaId = this.findLastParagraphId()
          if (lastParaId) {
            const lastPara = this.pool.nodes.get(lastParaId) as unknown as Paragraph | undefined
            if (lastPara) {
              const endOffset = this.getParagraphTextLength(lastPara)
              this.store.setCursor({ paragraphPath: [this.doc.id, lastParaId], offset: endOffset, visible: true })
            }
          }
        } else if (firstItemTop >= 0 && docY < firstItemTop) {
          // 点击在所有内容上方 → 光标移到第一个段落开头
          const firstParaId = this.findFirstParagraphId()
          if (firstParaId) {
            this.store.setCursor({ paragraphPath: [this.doc.id, firstParaId], offset: 0, visible: true })
          }
        }
        // 行间空白 (在内容范围内但未命中任何 item) → 光标保持原位, 不移动
      }
    }

    // 单击清空选区 (双击/三击已处理选区则跳过)
    if (!this.mouseHandler.wasMultiClick()) {
      this.store.updateSelection({ active: false })
    }

    // 无论命中与否都重绘
    this.draw.render(this.pool, this.store.state.runtime)
  }

  /** 块间空白命中: 上下最近的块 (契约 §31.3.1) */
  private resolveBlockGap(
    page: import('./layout/core/SLIF').SLIFPage,
    localY: number,
  ): { above: BlockBound | null; below: BlockBound | null } | null {
    const blocks = new Map<string, BlockBound>()
    const add = (blockId: string, type: string, top: number, bottom: number): void => {
      const prev = blocks.get(blockId)
      if (!prev) { blocks.set(blockId, { blockId, type, top, bottom }); return }
      prev.top = Math.min(prev.top, top)
      prev.bottom = Math.max(prev.bottom, bottom)
    }

    for (const item of page.items) {
      if (item.type === 'table') {
        const fallbackH = (item.rows || []).reduce((sum, row) => sum + Math.max(row.height || 24, 24) + 1, 0)
        add(item.nodeId, 'table', item.y, item.y + (item.height || fallbackH))
        continue
      }
      if (item.type === 'image' || item.type === 'separator') {
        add(item.nodeId, item.type, item.y, item.y + (item.height || item.ascent + item.descent))
        continue
      }
      const para = this.findParagraphContaining(item.nodeId)
      if (!para) continue
      const h = item.ascent + item.descent || item.height || 16
      add(para.id, 'paragraph', item.y, item.y + h)
    }

    let above: BlockBound | null = null
    let below: BlockBound | null = null
    for (const b of blocks.values()) {
      if (localY >= b.top && localY <= b.bottom) return null // 点在块旁边, 保持原行为
      if (b.bottom <= localY && (!above || b.bottom > above.bottom)) above = b
      if (b.top >= localY && (!below || b.top < below.top)) below = b
    }
    return above || below ? { above, below } : null
  }

  /** 块间空白落点: 相邻段落优先, 否则表外光标 (绝不插节点) */
  private applyGapCaret(gap: { above: BlockBound | null; below: BlockBound | null }): boolean {    if (gap.above?.type === 'paragraph') {
      const path = [this.doc.id, gap.above.blockId]
      this.store.setCursor({ paragraphPath: path, offset: this.getParagraphTextLengthById(gap.above.blockId), visible: true })
      return true
    }
    if (gap.below?.type === 'paragraph') {
      const path = [this.doc.id, gap.below.blockId]
      this.store.setCursor({ paragraphPath: path, offset: 0, visible: true })
      return true
    }
    if (gap.above?.type === 'table') {
      this.setBlockCaret({ blockId: gap.above.blockId, side: 'after' })
      return true
    }
    if (gap.below?.type === 'table') {
      this.setBlockCaret({ blockId: gap.below.blockId, side: 'before' })
      return true
    }
    return false
  }

  /**
   * 点击表格行右侧空白 → 光标落到该行末尾 (Word 交互, 契约 §31.3.1)。
   *
   * 命中条件: 点在表格右边界之外, 且纵向落在某一行 (或跨页重复表头) 的行带内。
   * 只移动光标, 不改文档结构; 行带之外的点击仍走块间空白/表外光标逻辑。
   */
  private applyTableRowSideCaret(
    page: import('./layout/core/SLIF').SLIFPage,
    localX: number,
    localY: number,
  ): boolean {
    for (const item of page.items) {
      if (item.type !== 'table' || !item.rows || item.rows.length === 0) continue
      const right = item.x + (item.width || 0)
      if (localX <= right + 2) continue // 只在表格右侧空白
      const top = item.y
      const headerH = tableHeaderRowsHeight(item)
      if (headerH > 0 && localY >= top && localY < top + headerH) {
        // 跨页重复表头 → 逻辑首行 (表头行与首行是同一批 cell 节点)
        const header = item.headerRows?.[0] ?? item.rows[0]
        const modelRow = this.caretToRowEndCell(header)
        if (modelRow !== null) {
          this.setRowEndCaret({
            tableId: item.nodeId, pageIndex: page.pageIndex,
            top, height: headerH, rowIndex: modelRow,
          })
          return true
        }
        continue
      }
      let rowY = top + headerH
      for (let ri = 0; ri < item.rows.length; ri++) {
        const row = item.rows[ri]
        const rowH = Math.max(row.height || 24, 24)
        if (localY >= rowY && localY < rowY + rowH) {
          const modelRow = this.caretToRowEndCell(row)
          if (modelRow === null) return false
          this.setRowEndCaret({
            tableId: item.nodeId, pageIndex: page.pageIndex,
            top: rowY, height: rowH, rowIndex: modelRow,
          })
          return true
        }
        rowY += rowH + TABLE_ROW_GAP
      }
    }
    return false
  }

  /** 行尾光标的绘制位置 (transient; 不移动文本插入点) */
  private setRowEndCaret(caret: RowEndCaret): void {
    this.rowEndCaret = caret
    this.draw.rowEndCaret = { ...caret }
  }

  /** 当前行尾光标 (副本; 契约 §31.3.1) */
  getRowEndCaret(): RowEndCaret | null {
    return this.rowEndCaret ? { ...this.rowEndCaret } : null
  }

  /** 清除行尾光标并重绘 (输入/点击/文档变更时调用) */
  clearRowEndCaret(): void {
    if (!this.rowEndCaret) return
    this.rowEndCaret = null
    this.draw.rowEndCaret = null
    this.draw.render(this.pool, this.store.state.runtime)
  }

  /**
   * 光标落到一个 SLIF 行**最右单元格**最后段落的末尾。
   * 用 fragment 自带的 cell.id 定位 —— 跨页表格的 row 下标是 fragment 局部的,
   * 拿它去查模型行会在续页上落错行。返回该行的**模型行下标**。
   */
  private caretToRowEndCell(row: import('./layout/core/SLIF').SLIFRow): number | null {
    let best: import('./layout/core/SLIF').SLIFCell | null = null
    for (const cell of row.cells) {
      if (!best || cell.x + cell.width > best.x + best.width) best = cell
    }
    if (!best?.id) return null
    const paraId = this.lastParagraphInCell(best.id)
    if (!paraId) return null
    this.store.setCursor({
      paragraphPath: [this.doc.id, paraId],
      offset: this.getParagraphTextLengthById(paraId),
      visible: true,
    })
    return this.cellRowPosition(best.id)?.row ?? null
  }

  /** 单元格 → 所在行/表 (跨页 fragment 用 cell.id 反查模型行, 不猜下标) */
  private cellRowPosition(cellId: string): { tableId: string; row: number } | null {
    for (const [, node] of this.pool.nodes) {
      if (node.type !== NodeType.ROW) continue
      const row = node as unknown as { id: string; children?: readonly string[] }
      if (!row.children?.includes(cellId)) continue
      for (const [, t] of this.pool.nodes) {
        if (t.type !== NodeType.TABLE) continue
        const table = t as unknown as { id: string; children?: readonly string[] }
        const rowIdx = table.children?.indexOf(row.id)
        if (rowIdx !== undefined && rowIdx >= 0) return { tableId: table.id, row: rowIdx }
      }
      return null
    }
    return null
  }

  private lastParagraphInCell(cellId: string): string | null {
    const kids = this.pool.getChildren(cellId)
    for (let i = kids.length - 1; i >= 0; i--) {
      const node = this.pool.nodes.get(kids[i])
      if (!node) continue
      if (node.type === NodeType.PARAGRAPH) return node.id
      if (node.type === NodeType.TABLE) {
        // 嵌套表: 最后一行 → 最右单元格 → 递归
        const rows = this.pool.getChildren(node.id)
        for (let r = rows.length - 1; r >= 0; r--) {
          const cells = this.pool.getChildren(rows[r])
          for (let c = cells.length - 1; c >= 0; c--) {
            const para = this.lastParagraphInCell(cells[c])
            if (para) return para
          }
        }
      }
    }
    return null
  }

  /** 在 pool 中查找包含 nodeId 的 Paragraph */
  findParagraphContaining(nodeId: string): Paragraph | null {
    for (const [, node] of this.pool.nodes) {
      if (node.type === 'paragraph') {
        const para = node as unknown as Paragraph
        if (para.children.includes(nodeId) || nodeId === node.id) return para
      }
    }
    return null
  }

  /** 块级逻辑流中第一个段落 ID (跳过 table/image/separator/section_break), 无则 null */
  private findFirstParagraphId(): string | null {
    for (const id of bodyBlockSpine(this.doc, this.pool)) {
      if (this.pool.nodes.get(id)?.type === 'paragraph') return id
    }
    return null
  }

  /** 块级逻辑流中最后一个段落 ID (跳过 table/image/separator/section_break), 无则 null */
  private findLastParagraphId(): string | null {
    const spine = bodyBlockSpine(this.doc, this.pool)
    for (let i = spine.length - 1; i >= 0; i--) {
      if (this.pool.nodes.get(spine[i])?.type === 'paragraph') return spine[i]
    }
    return null
  }

  /**
   * 将鼠标事件解析为「原始命中」— 页面局部坐标 + 命中 nodeId (Level 1)。
   * resolveMouseHit 与 resolveContextAt 共用; 返回 null 表示无页面或目标页面缺失。
   */
  private resolveRawHit(e: MouseEvent): {
    nodeId: string | null
    pageIndex: number
    localX: number
    localY: number
    page: import('./layout/core/SLIF').SLIFPage
  } | null {
    const rect = this.host.viewport.bounds()
    const { scale, scrollY } = this.draw.getCoordinateSystem().transform

    // 屏幕坐标 → 文档坐标 (统一通过 TableCoordUtil, v20.35 修复: 之前缺少 /scale)
    const { x: docX0, y: docY0 } = screenToDoc(e.clientX, e.clientY, scale, scrollY, rect)

    const pages = this.draw.getPages()
    if (pages.length === 0) return null

    // 分页间隙 — 命中检测要把带间隙的文档 Y 反查到正确的 pageIndex + 页面内 localY
    const gap = this.draw.getPageVerticalGap()
    const { pageIndex, localY } = findPageByDocY(docY0, pages, gap)
    const page = pages[pageIndex]
    if (!page) return null

    const viewportW = this.host.viewport.size().width
    const offsetX = pageCenteringOffset(page.width, viewportW, scale)
    const localX = docX0 - offsetX / scale
    // 命中检测 — 可能返回 null (空段落/点击在内容下方)
    const nodeId = this.draw.getHitTestIndex().hitTest(localX, localY, pageIndex)

    return { nodeId, pageIndex, localX, localY, page }
  }

  /**
   * 将鼠标事件解析为文档命中信息 (handleClick 与格式刷 FormatPainter.applyToClickTarget 共用)。
   * 返回 null 表示无页面或目标页面缺失, 调用方据此提前返回。
   * 薄包装: 委托 resolveRawHit, 仅做字段名映射 (保持既有公开签名兼容)。
   */
  resolveMouseHit(e: MouseEvent): {
    nodeId: string | null
    docX: number
    docY: number
    page: import('./layout/core/SLIF').SLIFPage
  } | null {
    const hit = this.resolveRawHit(e)
    if (!hit) return null
    return { nodeId: hit.nodeId, docX: hit.localX, docY: hit.localY, page: hit.page }
  }

  /**
   * 解析右键命中上下文 — 只读编辑器上下文快照 (契约 RULE 10)。
   *
   * 只描述文档/编辑器事实, 不含菜单项、动作或 React 状态; 无副作用。
   * 数据采集: resolveRawHit (坐标变换 + Level 1) → getEntryType / hitTestTable
   * (Level 2) → findControlItemAt (design/edit/form) → 页眉页脚区域边界 →
   * 选区投影, 最终委托纯函数 buildContextSnapshot 判别上下文种类。
   */
  resolveContextAt(e: MouseEvent): EditorContextSnapshot {
    const raw = this.resolveRawHit(e)
    if (!raw) {
      return { kind: 'blank', pageIndex: 0, localX: 0, localY: 0, sectionFact: null }
    }
    const { nodeId, pageIndex, localX, localY, page } = raw

    // 1. 页眉/页脚区域 (优先于其他命中)
    let headerFooterSection: 'header' | 'footer' | null = null
    if (localX >= 0 && localX <= page.width) {
      const headerH = page.headerHeight ?? 42
      if (localY >= 0 && localY <= headerH) {
        headerFooterSection = 'header'
      } else {
        const footerH = page.footerHeight ?? 42
        if (localY >= page.height - footerH && localY <= page.height) headerFooterSection = 'footer'
      }
    }

    // 2. 交互模式 (design/edit/form) smarttext 控件命中 — 供右键菜单派生
    //    「属性」动作 (契约 §12.7; 编辑/表单同样可对控件开属性配置)。
    const mode = this.store.state.runtime.view.mode
    const controlId = (mode === 'design' || mode === 'edit' || mode === 'form')
      ? findControlItemAt(page, localX, localY)
      : null

    // 3. Level 1 命中类型
    const hitIndex = this.draw.getHitTestIndex()
    const entryType = nodeId ? hitIndex.getEntryType(pageIndex, nodeId) : null

    // 4. cell / text 命中 (Level 2 或 body 文本)
    let cellPosition: CellPosition | null = null
    let textHit: import('./context/EditorContext').TextHit | null = null

    if (entryType === 'table' && nodeId) {
      const tableItem = hitIndex.getTableItem(pageIndex, nodeId)
      if (tableItem) {
        const tableResult = hitIndex.hitTestTable(tableItem, localX, localY, this.pool, this.doc.id)
        if (tableResult) {
          const paraId = tableResult.paraPath[tableResult.paraPath.length - 1]
          cellPosition = resolveCellPosition(paraId, this.pool)
          if (cellPosition) {
            textHit = {
              paragraphId: paraId,
              paragraphPath: tableResult.paraPath,
              offset: tableResult.offset,
              scope: getCaretScope(tableResult.paraPath, this.pool),
            }
          }
        }
      }
    } else if (nodeId) {
      // 正文文本命中 (nodeId 为 text 节点 id → 反查所属段落)
      const para = this.findParagraphContaining(nodeId)
      if (para) {
        const paraPath = [this.doc.id, para.id]
        textHit = {
          paragraphId: para.id,
          paragraphPath: paraPath,
          offset: this.computeOffsetAtX(para, localX, localY, page),
          scope: getCaretScope(paraPath, this.pool),
        }
      }
    }

    // 表格「填写时可增长」开关 (契约 §12.9) —— buildContextSnapshot 是纯函数,
    // 该事实必须由边界采集后传入 (与 headerFooterSection / controlId 同旨)。
    const tableHitId = cellPosition?.tableId ?? (entryType === 'table' ? nodeId : null)
    const tableGrowable = tableHitId !== null && this.isTableGrowable(tableHitId)

    // 命中点所属节事实 (契约 §31.2 R1 / §31.14)。与 tableGrowable 同旨: 纯函数
    // buildContextSnapshot 不能查池, 事实必须由边界采集后传入。
    //
    // 归属问的是"命中点**内容**被哪个节包着" —— 所以从命中块 (段落/表格) 上溯,
    // 而不是从被命中的内联文本节点 (两者 R1 结果相同, 但 block 才是语义单位)。
    // 页眉/页脚段落 ⇒ sectionOf 返回 null, 正确 (它们不在 body 的结构树里)。
    const hitBlockId = textHit?.paragraphId
      ?? (entryType === 'table' ? nodeId : null)
      ?? nodeId
    const sectionFact = this.buildSectionFact(hitBlockId)

    // 命中文字上的修订事实 (契约 §12.13) —— 与 sectionFact 同旨: 纯函数
    // buildContextSnapshot 不能查池, 事实必须由边界采集后传入。
    const revisionFact = textHit ? this.revisionFactAt(textHit.paragraphId, textHit.offset) : null

    return buildContextSnapshot({
      nodeId,
      entryType,
      pageIndex,
      localX,
      localY,
      headerFooterSection,
      controlId,
      cellPosition,
      textHit,
      tableGrowable,
      siblings: this.resolveHitSiblings(textHit),
      selection: this.store.state.runtime.selection,
      sectionFact,
      revisionFact,
    })
  }

  /**
   * 采集命中字符所在的文字节点上的修订 (契约 §12.13)。
   *
   * 偏移解析与"光标下是哪个字符"的边界偏置都在 `resolveRevisionFact` 里
   * (纯函数, 可单测) —— 这里只提供池访问。
   */
  private revisionFactAt(
    paragraphId: string, offset: number,
  ): import('./context/EditorContext').ContextRevisionFact | null {
    const para = this.pool.nodes.get(paragraphId) as { children?: readonly string[] } | undefined
    return resolveRevisionFact(
      para,
      this.pool.resolveCharOffset(paragraphId, offset),
      (id) => this.pool.nodes.get(id) as import('./context/EditorContext').RevisionNodeView | undefined,
    )
  }

  /**
   * 采集命中块所属的节事实 (契约 §31.2 R1)。
   *
   * `insertable` 判的是**命中块能否在结构上容纳一个兄弟节** —— 即它的真实父容器
   * 落在 body / section。命中落在表格 cell 内时 `resolveBlockParent` 返回 null,
   * 于是"插入节"在菜单里置灰: cell 里放 Section 是 §31.13 的非法结构, 不是未支持。
   */
  private buildSectionFact(hitBlockId: string | null): import('./context/EditorContext').ContextSectionFact | null {
    if (!hitBlockId) return null
    const sectionId = sectionOf(hitBlockId, this.pool)
    if (!sectionId) return null
    const placement = resolveBlockParent(sectionId, this.doc, this.pool)
    if (!placement) return null
    return {
      id: sectionId,
      index: placement.index,
      siblingCount: this.pool.getChildren(placement.containerId).length,
      insertable: resolveBlockParent(hitBlockId, this.doc, this.pool) !== null,
    }
  }

  /**
   * 解析命中段落在其作用域内的有序兄弟段落 id (供跨段落选区覆盖判定)。
   * 仅 body / cell 段落返回兄弟数组 (header/footer 命中走 headerFooterRegion 分支,
   * 不参与 isCoversPoint 的 text/cell 覆盖判定)。
   */
  private resolveHitSiblings(textHit: import('./context/EditorContext').TextHit | null): readonly string[] | undefined {
    if (!textHit) return undefined
    const region = resolveParagraphRegion(textHit.paragraphId, this.doc, this.pool)
    if (!region) return undefined
    if (isPoolRegion(region)) return region.siblings
    return undefined
  }

  /** 根据文档坐标 X/Y 计算段落内的字符偏移 — Phase 5 使用 page.items 直接过滤 */
  computeOffsetAtX(para: Paragraph, docX: number, docY: number, page: import('./layout/core/SLIF').SLIFPage): number {
    // Phase 5: 使用 page.items 直接过滤 (不再需要 getFlatPageItems 展平)
    const related = page.items
      .filter(it => para.children.includes(it.nodeId) || it.nodeId === para.id)
    // items 已按 Y 排序 (LayoutEngine 顺序插入), 此处不需额外 sort
    // 同一行内可能含多个 text item (局部选区格式化会拆分 TextNode),
    // 故越过 item 右边界后需继续检查后续 item, 而非提前返回 (行尾点击定位)。
    return computeOffsetInItems(related, docX, docY, this.measurer)
  }

  /** 计算段落内所有文本节点的总字符数 (文本节点计 text.length, 非文本节点计 1) */
  private getParagraphTextLengthById(paraId: string): number {
    return paragraphTextLength(this.pool, paraId)
  }

  /** 计算段落内所有文本节点的总字符数 (按段落对象) */
  private getParagraphTextLength(para: Paragraph): number {
    return this.getParagraphTextLengthById(para.id)
  }

  /** 获取页面中最后一个 SLIF item 的底部 Y 坐标, 无内容返回 -1 */
  private getPageContentBottom(page: import('./layout/core/SLIF').SLIFPage): number {
    if (page.items.length === 0) return -1
    let maxBottom = 0
    for (const item of page.items) {
      const bottom = item.y + item.ascent + item.descent
      if (bottom > maxBottom) maxBottom = bottom
    }
    return maxBottom
  }

  /** 获取页面中第一个 SLIF item 的顶部 Y 坐标, 无内容返回 -1 */
  private getPageContentTop(page: import('./layout/core/SLIF').SLIFPage): number {
    if (page.items.length === 0) return -1
    return page.items[0].y
  }

  /**
   * 收集选区覆盖的所有文本节点 ID (同段/跨段)。
   * 空选区 (起止重合) 返回空数组。委托 SelectionCollector (§11.2)。
   */
  private collectSelectionTextNodeIds(selection: SelectionState): string[] {
    const anchorParaId = selection.anchor.paragraphPath[selection.anchor.paragraphPath.length - 1]
    const focusParaId = selection.focus.paragraphPath[selection.focus.paragraphPath.length - 1]
    const sp = selectionSpine(this.doc, this.pool, anchorParaId, focusParaId)
    if (!sp) return []
    const segments = collectSelectionSegments(
      sp.spine, anchorParaId, selection.anchor.offset,
      focusParaId, selection.focus.offset,
    )
    const nodeIds: string[] = []
    for (const s of segments) {
      nodeIds.push(...collectTextNodeIds(this.pool, s.paraId, s.start, s.end))
    }
    return nodeIds
  }

  /**
   * 收集选区覆盖的段落区间 (同段/跨段)。每段一个 FormatRange。
   * 空选区 (起止重合) 返回空数组。跨段遍历委托 SelectionCollector (§11.2)。
   */
  collectSelectionRanges(selection: SelectionState): FormatRange[] {
    const anchorParaId = selection.anchor.paragraphPath[selection.anchor.paragraphPath.length - 1]
    const focusParaId = selection.focus.paragraphPath[selection.focus.paragraphPath.length - 1]

    // 同段: 保留完整 anchor 段落路径 (原行为)
    if (anchorParaId === focusParaId) {
      const start = Math.min(selection.anchor.offset, selection.focus.offset)
      const end = Math.max(selection.anchor.offset, selection.focus.offset)
      if (start < end) return [{ path: [...selection.anchor.paragraphPath], start, end }]
      return []
    }

    // 跨段: 区域感知读序 (body 展平 / header / footer), 委托 collectSelectionSegments
    const sp = selectionSpine(this.doc, this.pool, anchorParaId, focusParaId)
    if (!sp) return []
    const segments = collectSelectionSegments(
      sp.spine, anchorParaId, selection.anchor.offset,
      focusParaId, selection.focus.offset,
    )
    return segments.map((s) => ({
      path: [this.doc.id, s.paraId],
      start: s.start,
      end: s.end === Number.MAX_SAFE_INTEGER ? paragraphTextLength(this.pool, s.paraId) : s.end,
    }))
  }

  /**
   * 解析本次格式操作的目标段落区间。
   * 优先取选区覆盖的区间；无选区/空选区时回退到光标处整个文本节点。
   * 无法确定目标 (无段落路径或偏移解析失败) 返回 null, 调用方应直接 return。
   */
  private resolveTargetFormatRanges(selection: SelectionState, cursor: CursorState): FormatRange[] | null {
    if (selection.active) {
      const ranges = this.collectSelectionRanges(selection)
      if (ranges.length > 0) return ranges
    }
    // 无选区 → 只作用于光标处整个文本节点 (保留旧行为)
    if (cursor.paragraphPath.length === 0) return null
    const paraId = cursor.paragraphPath[cursor.paragraphPath.length - 1]
    const resolved = this.pool.resolveCharOffset(paraId, cursor.offset)
    if (!resolved) return null
    const node = this.pool.nodes.get(resolved.textNodeId) as { type?: string; text?: string } | undefined
    if (node?.type !== 'text') return null
    const start = this.pool.getCharOffset(paraId, resolved.textNodeId, 0)
    return [{ path: [...cursor.paragraphPath], start, end: start + (node.text || '').length }]
  }

  /** 读取选区区间内首个文本节点的样式 (供 toggle 方向判断) */
  private getFirstRangeTextNodeStyle(range: FormatRange): Record<string, unknown> | null {
    const node = findFirstTextNodeInRange(this.pool, range)
    return node ? (node as unknown as Record<string, unknown>) : null
  }

  /**
   * 将光标定位到指定点并折叠选区 (锚点/焦点跟随该点, active=false)。
   * 供"应用格式后只保留光标"类场景复用, 避免 setCursor + setSelection 组合重复。
   */
  collapseSelectionToPoint(paragraphPath: string[], offset: number): void {
    this.store.setCursor({ paragraphPath, offset, visible: true })
    this.store.setSelection({
      anchor: { paragraphPath: [...paragraphPath], offset, visible: false },
      focus: { paragraphPath: [...paragraphPath], offset, visible: false },
      active: false,
      granularity: 'character',
    })
  }

  getDocument(): DocumentTree { return this.doc }
  /** 模板设计期属性 (契约 §12.1) — 编辑约束消费 (P1); 当前承载 */
  getTemplateDefinitions(): TemplateDefinitionStore | null { return this.templateDefinitions }
  /** 读取控件设计期提示文本 (契约 §12.1 tips) — 供 UI 悬浮提示消费 */
  getTip(nodeId: string): string | undefined {
    return this.templateDefinitions?.get(nodeId)?.tips
  }
  /** 读取控件设计期属性完整定义 (契约 §12.5) — 供设计态属性编辑面板展示 */
  getControlDefinition(nodeId: string): TemplateDefinition | undefined {
    return this.templateDefinitions?.get(nodeId)
  }
  /**
   * 就地编辑控件设计期属性 (契约 §12.5) — 经 UpdateControlDefinitionCommand。
   * 整体替换语义: 传入「编辑后的完整 def」, undefined/空对象 → 删除条目。
   * store 为 per-editor 实例 (§7.6), 惰性建立以支撑空白文档设计态。
   */
  setControlDefinition(nodeId: string, definition?: TemplateDefinition): void {
    if (!this.templateDefinitions) {
      this.templateDefinitions = new TemplateDefinitionStore()
      this.draw.setDocument(this.doc, this.pool, this.presentationStyles, this.templateDefinitions)
    }
    this.execCommand(new UpdateControlDefinitionCommand(
      generateCommandId(), Date.now(), 'user', nodeId, definition,
    ))
  }
  /** 设计模式选中的控件节点 id (契约 §12.3), 无选中为 null */
  getSelectedControlId(): string | null { return this.store.state.designSelectedControlId }
  /** 选中/清除控件 (设计模式, 契约 §12.3) — null 清除选中, 同步 Draw 高亮并重绘 */
  selectControl(nodeId: string | null): void {
    this.store.setDesignSelectedControlId(nodeId)
    this.draw.designSelectedControlId = nodeId
    this.draw.render(this.pool, this.store.state.runtime)
  }
  /** 更新设计模式悬停控件 (契约 §12.3), null 清除 — 仅供 UI 悬浮提示, 不触发重绘 */
  setHoveredControl(nodeId: string | null): void {
    this.store.setDesignHoveredControlId(nodeId)
  }
  // ================================================================
  // 运行时控件交互 (契约 §12.6) — activeControlId 瞬态 + 值写入唯一路径
  // ================================================================

  /** 当前激活的运行时控件 id (瞬态, 不序列化, 无激活为 null) */
  getActiveControlId(): string | null {
    return this.store.state.activeControlId
  }
  /**
   * 激活/切换运行时控件 (契约 §12.6 运行时交互)。normal 模式点击 smarttext
   * → 激活控件 (而非段落 offset → caret)。null 等价于 deactivateControl()。
   * 激活后同步 Draw 重绘, 使 Canvas 静态 widget 与 React overlay 同帧对齐。
   */
  activateControl(nodeId: string | null): void {
    this.store.setActiveControlId(nodeId)
    // 无缝内联编辑: Draw 同步激活字段 → 渲染时隐藏该控件静态 field (框/值/▼)
    this.draw.activeControlNodeId = nodeId
    this.draw.render(this.pool, this.store.state.runtime)
  }
  /** 取消激活 (契约 §12.6), 清空瞬态 activeControlId 并重绘 */
  deactivateControl(): void {
    this.activateControl(null)
  }
  /**
   * 写入控件运行时值 (契约 §12.6, VR-3 唯一路径) — 先经 validateControlValue
   * 预校验 (与 SetControlValueCommand 同源 permissions/dictionary 候选),
   * 非法值返回拒绝理由 (不执行命令, 不突变), 合法值经 SetControlValueCommand
   * 入 undo 栈。返回的 ok 值即归一化后规范值 (undefined = 清空)。
   */
  setControlValue(nodeId: string, value: ControlValue | undefined): ControlValueValidationResult {
    const node = this.pool.nodes.get(nodeId) as SmartTextNode | undefined
    if (!node || node.type !== NodeType.SMART_TEXT) {
      return { ok: false, reason: 'type_mismatch' }
    }
    const permissions: ControlValuePermissions = {
      editable: this.templateDefinitions?.get(nodeId)?.editable,
    }
    const dictionaryId = node.element.format?.dictionary
    const dictionaryCandidates = dictionaryId ? this.dictionaries?.resolve(dictionaryId) : undefined
    const result = validateControlValue(value, node.element, permissions, dictionaryCandidates)
    if (!result.ok) return result
    this.execCommand(new SetControlValueCommand(
      generateCommandId(), Date.now(), 'user', nodeId, result.value,
    ))
    return result
  }
  /** 读取控件运行时值 (契约 §2.1); 非 smarttext / 缺失返回 undefined */
  getControlValue(nodeId: string): ControlValue | undefined {
    const node = this.pool.nodes.get(nodeId) as SmartTextNode | undefined
    return node && node.type === NodeType.SMART_TEXT ? node.value : undefined
  }
  /**
   * 读取控件语义层 ElementMeta (契约 §12.5) —— 与 getControlValue /
   * getControlDefinition 同族的 by-nodeId 只读访问器, 供 UI 免于
   * 经 getPool() 裸强转读节点再取 .element。非 smarttext / 缺失 → undefined。
   */
  getElement(nodeId: string): ElementMeta | undefined {
    const node = this.pool.nodes.get(nodeId) as SmartTextNode | undefined
    return node && node.type === NodeType.SMART_TEXT ? node.element : undefined
  }
  /**
   * 文档级控件量表评分 (契约 §12.6.2 layer E) — 只读派生, 不产生命令,
   * 无 undo 影响, 不写文档。
   *
   * 候选集按 §12.6.4 优先级解析 (inline enums 存在则用其 data, 否则用
   * DictionaryProvider), 与 getControlSnapshot 同源判定 —— 评分与交互看到
   * 的是同一套候选, 不会出现"能选但不算分"的错位。
   *
   * 注意: 这不是 QCResult.score (合规分, 100 减扣分); 两者语义不同,
   * 不得合并 (§7.5)。
   */
  computeControlScore(): ScoreResult {
    const controls: ScorableControl[] = []
    for (const [, node] of this.pool.nodes) {
      if (node.type !== NodeType.SMART_TEXT) continue
      const st = node as SmartTextNode
      const format = st.element?.format
      const inlineEnums = format?.enums
      const dictionaryId = format?.dictionary
      const dictionaryCandidates = dictionaryId ? this.dictionaries?.resolve(dictionaryId) : undefined
      controls.push({
        nodeId: st.id,
        name: st.element?.name ?? '',
        value: st.value,
        candidates: inlineEnums !== undefined ? inlineEnums.data : dictionaryCandidates,
      })
    }
    return scoreControls(controls)
  }
  /**
   * 读取控件运行时快照 (契约 §12.6) — overlay 渲染/交互投影。
   * 非 smarttext 节点返回 null。字段正交, 无反向推导。
   */
  getControlSnapshot(nodeId: string): ControlSnapshot | null {
    const node = this.pool.nodes.get(nodeId) as SmartTextNode | undefined
    if (!node || node.type !== NodeType.SMART_TEXT) return null
    const def = this.templateDefinitions?.get(nodeId)
    const element = node.element
    const format = element.format
    const inlineEnums = format?.enums
    const dictionaryId = format?.dictionary
    const dictionaryCandidates = dictionaryId ? this.dictionaries?.resolve(dictionaryId) : undefined
    const candidates = inlineEnums !== undefined ? inlineEnums.data : dictionaryCandidates
    return {
      nodeId,
      placeholder: node.text,
      value: node.value,
      controlType: def?.controlType,
      dataType: format?.dataType,
      showType: format?.showType,
      options: candidates,
      multiple: inlineEnums?.multiple === true,
      enumEditable: inlineEnums?.editable,
      writable: (def?.editable !== false) && (element.readonly !== true),
      minRows: format?.minRows,
      scale: format?.scale,
      minLength: format?.minLength,
      maxLength: format?.maxLength,
      masked: element.privacy?.enabled === true,
      label: def?.label,
      tips: def?.tips,
    }
  }
  /** 控件视口 Client 矩形 (契约 §12.6 运行时 overlay 定位) — 委托 Draw 几何 */
  getControlClientRect(nodeId: string): { left: number; top: number; width: number; height: number } | null {
    return this.draw.getControlClientRect(nodeId)
  }
  /** 表格整块客户区矩形 (契约 §12.9) — 供填写态在表尾挂「+ 添加行」入口 */
  getTableClientRect(tableId: string): { left: number; top: number; width: number; height: number } | null {
    return this.draw.getTableClientRect(tableId)
  }
  /** 控件无缝内联编辑目标 (契约 §12.6) — 文本内容区几何 + 同 Canvas 字体, 供 overlay 透明无框编辑 */
  getControlEditTarget(nodeId: string): ControlEditTarget | null {
    return this.draw.getControlEditTarget(nodeId)
  }

  // ---- 批量数据绑定 (契约 §12.10) ----

  /**
   * 某控件的**字典型**枚举候选 (契约 §12.6.4) —— 绑定投影的 optionsOf 注入。
   *
   * 只提供「字典那一路」: inline `format.enums` 与字典的优先级由 ControlDisplay
   * 判定 (inline 恒优先), 不在这里重复。与 getControlSnapshot / computeControlScore
   * 同源 —— 三处读的是同一个 dictionary 字段。
   */
  private dictionaryCandidatesOf(nodeId: string): readonly ElementEnumOption[] | undefined {
    const node = this.pool.nodes.get(nodeId) as SmartTextNode | undefined
    const dictionaryId = node?.element?.format?.dictionary
    return dictionaryId ? this.dictionaries?.resolve(dictionaryId) : undefined
  }

  /**
   * 全文可绑定控件投影 (契约 §12.10.2 读方向)。
   *
   * 顺序 = 正文 → 页眉 → 页脚, 区域内按段落顺序 —— 取自 §31 的顺序原语
   * (bodyParagraphSpine / hfParagraphsForExport), 与导出件的 order 同源,
   * 不是"两份实现碰巧一样"。
   *
   * 同键多条**全部返回**并在 duplicates 里点名: 读方向也不隐藏歧义, 否则
   * 调用方看到没有重复信号就会以为可以安全回写 (契约 §12.10.2)。
   * 未填字段**不过滤** —— 「没填」是有意义的事实 (§12.11 的闸门就靠它)。
   */
  getBoundValues(opts?: {
    keyOf?: (element: ElementMeta | undefined) => string | undefined
  }): BoundValues {
    return boundControlProjectionOf({
      doc: this.doc,
      pool: this.pool,
      keyOf: opts?.keyOf,
      optionsOf: (id) => this.dictionaryCandidatesOf(id),
    })
  }

  /**
   * 批量按键写入 (契约 §12.10.2 写方向 / §12.10.3 写语义)。
   *
   * 四条不可含糊的行为:
   *   1. **不挑赢家**: 一个键命中多个节点 → 该键**一个都不写**, 只报 ambiguous
   *      并附候选 nodeId。静默填一个, 出来的是一份"看着填了、实则半空"的病历。
   *   2. **一律经 validateControlValue**: 与 setControlValue 同一道值边界
   *      (同源 permissions/dictionary 候选), 本 API 是新调用方, 不是第二道边界。
   *      VR-9/10/11 原样生效 —— 不做任何值强制转换, 匹配不上就报 reason。
   *   3. **部分成功是合法结果**: applied / rejected / ambiguous / unmatched 四个桶
   *      齐全, 谁也不被静默丢掉 (与 replaceAll 的 {replaced, rejected} 同口径)。
   *   4. **整批一个撤销单元**; 一个键都没匹配上 → **不产生撤销条目**。
   *
   * 键的解析走的就是 getBoundValues 那一份投影 —— 读方向与写方向不可能对不上。
   */
  setBoundValues(
    obj: Readonly<Record<string, ControlValue | undefined>>,
    opts?: {
      keyOf?: (element: ElementMeta | undefined) => string | undefined
      /** 命令作者标记 —— AI 建议采纳用 'ai-assistant', 缺省 'user' (不影响撤销/合并语义) */
      author?: string
    },
  ): BoundValuesWriteResult {
    const projection = this.getBoundValues({ keyOf: opts?.keyOf })

    // 键 → 节点。无身份的控件键是空串, 照常参与 (它们确实互相冲突)。
    const byKey = new Map<string, string[]>()
    for (const item of projection.items) {
      const arr = byKey.get(item.key)
      if (arr) arr.push(item.nodeId)
      else byKey.set(item.key, [item.nodeId])
    }

    const entries: BoundWriteEntry[] = []
    const ambiguous: BoundValuesWriteResult['ambiguous'] = []
    const unmatched: string[] = []

    for (const key of Object.keys(obj)) {
      // 空键**不可寻址**: 空串的意思是"这个控件没有规范身份", 不是"所有匿名控件
      // 共用的地址"。若允许写, 同一行调用会在文档里只有 1 个匿名控件时静默写中
      // 它、出现第 2 个时突然变 ambiguous —— 行为随无关改动翻转。故一律 unmatched。
      // 读方向照常返回这些条目 (key=''), 因为"没有身份"本身是有用的事实。
      if (key === '') { unmatched.push(key); continue }
      const nodeIds = byKey.get(key)
      if (!nodeIds) { unmatched.push(key); continue }
      if (nodeIds.length > 1) { ambiguous.push({ key, candidateNodeIds: [...nodeIds] }); continue }
      entries.push({ key, nodeId: nodeIds[0], value: obj[key] })
    }

    // 空批不入栈 (契约 §12.10.3)。注意: 全部键都歧义/未匹配时也走这条路。
    if (entries.length === 0) {
      return { applied: [], rejected: [], ambiguous, unmatched }
    }

    const cmd = new SetBoundValuesCommand(generateCommandId(), Date.now(), opts?.author ?? 'user', entries)
    this.execCommand(cmd)
    return {
      applied: [...cmd.applied],
      rejected: [...cmd.rejected],
      ambiguous,
      unmatched,
    }
  }

  /**
   * 完成时点的完整性闸门 (契约 §12.11) —— 只读查询。
   *
   * 判据是既有的 layer C (isControlValueComplete, §12.6.2): 「required 且空」。
   * 与 runQC() 的 score/grade **不是同一个事实** (那是合规分, §7.5), 故本方法
   * 不产生命令、不入 undo 栈、不碰 qc/ —— 宿主只要完整性时不必先算合规。
   * 引擎只回答"缺哪些"; 拦不拦是宿主的策略 (引擎不拥有保存)。
   *
   * missing 带 nodeId + paragraphPath, 宿主据此跳转到控件 —— 形状对齐
   * QCIssueLocation (QC 面板的点击定位依赖同一形状)。
   */
  validateRequired(): CompletenessResult {
    const missing = missingRequiredOf(this.getBoundValues(), this.doc.id)
    return { ok: missing.length === 0, missing }
  }

  // ---- 计算式引擎 (契约 §12.12) ----

  /**
   * 键索引与公式图的重建判据 —— 几次**整数/引用比较**, 不做任何遍历。
   *
   * 每条信号各管一类变更, 缺一条都有一个静默症状:
   *   cvPool 引用 + pool.structureVersion → 换文档 / 控件增删 (索引里的节点集合旧了)
   *   cvDefs 引用 + templateDefinitions.version → 换定义表 / 公式增删改
   *                                              (症状: 改了公式, 页面没反应)
   *   cvKeyIndexStale → element 变更即绑定键改名 (症状: 公式找不到键)
   *
   * **为什么数字之外还要比引用**: 两个计数器都会**撞号** —— 新池的 structureVersion
   * 从 0 重数, 旧池恰好停在 0 就相等; 从 artifact 读回的定义表版本 = 定义条数, 两份
   * 文档条数相同就相等。只比数字会在"换文档"那一刻静默沿用上一份文档的键索引, 而那
   * 是最难看出的一类错 (公式都在, 只是指向别人的节点)。
   *
   * **值的变化不在这里** —— 它最频繁 (每次输入), 交给 ComputedValues 内部的节点版本
   * 比对 (§12.12.6), 于是本方法在每次击键上只花几次比较。
   */
  private ensureComputedValuesSynced(): void {
    const defs = this.templateDefinitions
    const sv = this.pool.structureVersion
    const dv = defs?.version ?? 0
    if (this.cvPool === this.pool &&
        this.cvDefs === defs &&
        !this.cvKeyIndexStale &&
        this.cvStructureVersion === sv &&
        this.cvDefinitionVersion === dv) return
    this.syncComputedValues()
  }

  /** 重建键索引快照, 并让集合重建公式图 —— 两份东西同源 (同一份 §12.10 投影) */
  private syncComputedValues(): void {
    const projection = this.getBoundValues()
    this.cvIds = []
    this.cvKeyOf.clear()
    this.cvNodesByKey.clear()
    for (const item of projection.items) {
      this.cvIds.push(item.nodeId)
      this.cvKeyOf.set(item.nodeId, item.key)
      // 无身份的控件不进键索引 —— 它无法被引用, 正是 §12.12.3 的"未找到"
      if (item.key === '') continue
      const arr = this.cvNodesByKey.get(item.key) ?? []
      arr.push(item.nodeId)
      this.cvNodesByKey.set(item.key, arr)
    }
    this.cvPool = this.pool
    this.cvDefs = this.templateDefinitions
    this.cvStructureVersion = this.pool.structureVersion
    this.cvDefinitionVersion = this.templateDefinitions?.version ?? 0
    this.cvKeyIndexStale = false
    this.computedValues.reset()
  }

  /**
   * 注册一个集成方自定义函数 (契约 §12.12.2)。
   *
   * **信任级别等同插件**: 它是集成者自己的代码, 不是终端用户数据。求值器仍然
   * 触不到任何宿主全局, 只有注册过的纯函数可被调用。
   */
  registerCalcFunction(name: string, fn: CalcFunction): void {
    this.calcFunctions.set(name.toUpperCase(), fn)
  }

  /**
   * 试算 / 校验一条公式 (契约 §12.12.9) —— 作者化面的**唯一入口**。
   *
   * UI MUST NOT 伸进 `evaluation/` 内部: 引用怎么解析、撞键怎么办、时钟取哪一刻,
   * 都是引擎的事实。这里返回的 CalcResult 里错误是**分类**的
   * (未找到 / 撞键 / 语法 / 未知函数 / 环 / 类型), 不是一句"公式有误"。
   *
   * `forNodeId` 是正在编辑的控件: 试算它的新公式时, 引用它自己的键读的是**原始值**
   * 而不是它当前算出来的结果 (否则像在照镜子)。
   */
  evaluateFormula(formula: string, forNodeId?: string): CalcResult {
    this.ensureComputedValuesSynced()
    return this.computedValues.preview(formula, forNodeId)
  }

  /** 某控件的派生显示值 (契约 §12.12.8); 无公式/算不出 → undefined */
  getComputedDisplay(nodeId: string): string | undefined {
    this.ensureComputedValuesSynced()
    this.computedValues.ensure()
    return this.computedValues.displayOf(nodeId)
  }

  /** 某控件是否参与布局 (契约 §12.12.5); 无公式 → true */
  isControlVisible(nodeId: string): boolean {
    this.ensureComputedValuesSynced()
    this.computedValues.ensure()
    return this.computedValues.visibleOf(nodeId)
  }

  /** 有问题的公式 (供作者化面与诊断) —— 错误可分类, 便于逐条显示 */
  getFormulaErrors(): Array<{ nodeId: string; error: import('./evaluation/ExpressionEngine').CalcError }> {
    this.ensureComputedValuesSynced()
    this.computedValues.ensure()
    return this.computedValues.errors()
  }

  /**
   * 运行时填表导航 (契约 §12.6) — 返回 anchor 所属区域内 (页眉 / 正文 / 页脚)
   * 按阅读顺序排列的「可填控件」nodeId 列表: 仅含 smarttext 且可写非脱敏
   * (与 MouseHandler 激活谓词一致)。用于 Tab/回车在区域内跳转。
   */
  getRegionControlIds(anchorNodeId: string): string[] {
    // anchorNodeId 是控件 (smarttext) nodeId; 区域由「其所属段落」判定
    // (归属判的是段落 id, 直接传控件 id 会被误判为 body)。
    // 页眉/页脚必须带**变体**: 首页/偶数页变体是不同的兄弟数组 (契约 §7.9)。
    const anchorPara = this.findParagraphContaining(anchorNodeId)
    const loc = anchorPara ? resolveHfParagraphLocation(this.doc, anchorPara.id) : null
    const spine = loc
      ? regionSpine(this.doc, this.pool, loc.band, loc.variant)
      : regionSpine(this.doc, this.pool, 'body')
    const ids: string[] = []
    for (const paraId of spine) {
      const para = this.pool.nodes.get(paraId) as { children?: readonly string[] } | undefined
      if (!para?.children) continue
      for (const cid of para.children) {
        const n = this.pool.nodes.get(cid) as { type?: string } | undefined
        if (n?.type !== NodeType.SMART_TEXT) continue
        const snap = this.getControlSnapshot(cid)
        if (snap && !snap.masked && snap.writable) ids.push(cid)
      }
    }
    return ids
  }
  /** 相邻可填控件 (dir +1 下一个 / -1 上一个), 区域内环绕; 无则 null */
  getAdjacentControlId(nodeId: string, dir: 1 | -1): string | null {
    const ids = this.getRegionControlIds(nodeId)
    if (ids.length === 0) return null
    const i = ids.indexOf(nodeId)
    if (i < 0) return ids[0]
    return ids[(i + dir + ids.length) % ids.length]
  }
  /**
   * 原子应用控件配置 (契约 §12.7) — 控件配置弹框「应用/确定」的唯一提交点。
   *
   * 一层一命令: element → UpdateControlElementCommand; definition →
   * UpdateControlDefinitionCommand (整体替换); 值语义不兼容时清空 →
   * SetControlValueCommand。三者经 beginMacro/endMacro 合并为单个 undo 单元
   * (RULE 11)。element 与 definition 均无实质变化时不产生任何命令 (§7.8)。
   *
   * 值复校验 (契约 §12.7): 用 新 element + 新 def 的 permissions/字典 对旧
   * value 复校验, 除 write_locked 外的任何拒绝 → 清空 undefined
   * (write_locked 保留旧记录值)。
   *
   * 占位符同步: 值空 且 text 恰等于 `[oldName]` 时同步为 `[newName]` (不覆盖
   * 作者自定义占位符, 不改已填值)。
   */
  applyControlConfig(
    nodeId: string,
    element: ElementMeta,
    definition?: TemplateDefinition,
    opts?: { clearValueIfIncompatible?: boolean },
  ): void {
    const node = this.pool.nodes.get(nodeId) as SmartTextNode | undefined
    if (!node || node.type !== NodeType.SMART_TEXT) return
    const curDef = this.templateDefinitions?.get(nodeId)
    const elementChanged = !elementEquals(node.element, element)
    const defChanged = !definitionEquals(curDef, definition)
    if (!elementChanged && !defChanged) return

    // 占位符同步 (见上方 JSDoc 规则)
    let nextText: string | undefined
    if (elementChanged) {
      const oldName = node.element.name
      if (oldName !== element.name && node.text === `[${oldName}]` && isControlValueEmpty(node.value)) {
        nextText = `[${element.name}]`
      }
    }

    // 值语义复校验决策 (宏外预判, 纯计算; 用新 element / 新 def 的权限与字典)
    let planClear = false
    if (opts?.clearValueIfIncompatible !== false) {
      const permissions: ControlValuePermissions = { editable: definition?.editable }
      const dictId = element.format?.dictionary
      const dictCandidates = dictId ? this.dictionaries?.resolve(dictId) : undefined
      const check = validateControlValue(node.value, element, permissions, dictCandidates)
      planClear = !check.ok && check.reason !== 'write_locked'
    }

    this.commandManager.beginMacro()
    // 执行顺序 = 宏 undo 逆序的逆序: 值先清 (旧 element 仍可写), def 再改,
    // element 最后换 —— 保证 undo 时先还原 element 再还原 value (值还原需在
    // 旧语义下通过 validateControlValue)。值语义复校验决策基于「新」语义,
    // 但清空命令只校验 undefined (旧 element 非写锁即合法), 两层各自正确。
    if (planClear) {
      this.execCommand(new SetControlValueCommand(
        generateCommandId(), Date.now(), 'user', nodeId, undefined,
      ))
    }
    if (defChanged) this.setControlDefinition(nodeId, definition)
    if (elementChanged) {
      this.execCommand(new UpdateControlElementCommand(
        generateCommandId(), Date.now(), 'user', nodeId, element, nextText,
      ))
    }
    this.commandManager.endMacro()
  }

  /**
   * 删除设计模式选中的控件 (契约 §12.3) — 走 RemoveControlCommand,
   * deletable 守卫 (§12.1) 在命令 forward 内执行。
   * 返回是否实际删除; 守卫拒绝 (deletable:false) 时保留选中并返回 false。
   */
  deleteSelectedControl(): boolean {
    const nodeId = this.store.state.designSelectedControlId
    if (!nodeId) return false
    const para = this.findParagraphContaining(nodeId)
    if (!para) return false
    this.execCommand(new RemoveControlCommand(
      generateCommandId(), Date.now(), 'user', [this.doc.id, para.id], nodeId,
    ))
    if (this.pool.nodes.has(nodeId)) return false // 守卫拒绝 (deletable:false) 或未删除
    this.selectControl(null)
    return true
  }
  /**
   * 节点删除门面 (设计 v2 §6) — 按节点类型路由到既有 Command,
   * 返回是否实际删除 (拒绝/守卫失败返回 false)。
   *
   * 路由:
   *   - 段落 (body 或 Section 内): RemoveNodesCommand, body 必须保留 ≥1 段落
   *   - image: 块级图从**真实父容器**摘除; 段落内联图从所属段落 children 摘除
   *   - separator/section_break/table: RemoveNodesCommand (真实父容器)
   *   - section: RemoveNodesCommand 删整个节 (含其子树快照, 可 undo)
   *   - smarttext: RemoveControlCommand (deletable 守卫 §12.1)
   *   - cell / row / column / header·footer 内节点: 拒绝 (P2 再定)
   *
   * 容器身份与下标一律用 **R2 的真实结构下标** (契约 §31.6 Q9②③): 删除命令按
   * 真容器快照与恢复, 用逻辑流下标代替会让 undo 把内容还原到错误的容器。
   */
  deleteNode(nodeId: string): boolean {
    const node = this.pool.nodes.get(nodeId)
    if (!node) return false

    /**
     * 从真实父容器 (body / section) 摘除块级节点, 光标回落到最近段落。
     *
     * `ensureBodyParagraph`: 删掉 body 里最后一个块后补一个空段落 —— 这是
     * **Editor 层"body 始终可编辑"的既有不变量**的延续 (今天由
     * `case 'paragraph'` 的拒绝 + EnsureBodyParagraphCommand 的修复共同维持),
     * 不是 Section 模型规则 (模型层 `children=[]` 恒合法)。补在**同一个命令内**
     * 而非 MacroCommand, 才能让 undo 精确还原 (见 RemoveNodesCommand 的注释)。
     */
    const removeBlock = (ensureBodyParagraph = false): boolean => {
      const parent = resolveBlockParent(nodeId, this.doc, this.pool)
      if (!parent) return false
      const container: { kind: 'body' } | { kind: 'section'; sectionId: string } =
        parent.kind === 'section'
          ? { kind: 'section', sectionId: parent.containerId }
          : { kind: 'body' }
      this.execCommand(new RemoveNodesCommand(
        generateCommandId(), Date.now(), 'user',
        [{ container, nodeIds: [nodeId] }],
        this.cursorAfterBlockRemoval(parent.containerId, parent.index),
        { ensureBodyParagraph },
      ))
      return true
    }

    switch (node.type) {
      case 'paragraph': {
        // 仅 body / Section 内段落可整段删除; cell 内段落由表格结构 API 管理, 拒绝
        const parent = resolveBlockParent(nodeId, this.doc, this.pool)
        if (!parent) return false
        // 守卫: body 必须保留 ≥1 段落 (口径经 W2, 契约 §31.7)
        if (bodyParagraphCount(this.doc, this.pool) <= 1) return false
        return removeBlock()
      }
      case 'image': {
        // 块级图片: 从真实父容器摘除 (删掉最后一个块时同命令内补空段落)
        if (resolveBlockParent(nodeId, this.doc, this.pool)) return removeBlock(true)
        // 段落内联图片 (insertImage 默认): 从所属段落 children 摘除, 光标回落到图片原位
        const para = this.findParagraphContaining(nodeId)
        if (para) {
          const offset = this.pool.getCharOffset(para.id, nodeId, 0)
          this.execCommand(new RemoveNodesCommand(
            generateCommandId(), Date.now(), 'user',
            [{ container: { kind: 'paragraph', paraId: para.id }, nodeIds: [nodeId] }],
            { paragraphPath: [this.doc.id, para.id], offset, visible: true },
          ))
          return true
        }
        return false
      }
      case 'separator':
      case 'section_break':
      case 'table':
        // 块删除统一兜底: body 被删空时同一命令内补空段落 (契约 §31.3.1)
        return removeBlock(true)
      case 'section':
        // 删掉 body 里最后一个块会让 body 变空 → 同一命令内补一个空段落
        // (Editor 层"body 始终可编辑"不变量的延续, 见 removeBlock 注释)
        return removeBlock(true)
      case 'smarttext': {
        const para = this.findParagraphContaining(nodeId)
        if (!para) return false
        this.execCommand(new RemoveControlCommand(
          generateCommandId(), Date.now(), 'user', [this.doc.id, para.id], nodeId,
        ))
        return !this.pool.nodes.has(nodeId)
      }
      default:
        return false
    }
  }
  /**
   * 删除块级节点后, 光标回落到最近段落 (后一个优先, 否则前一个)。
   *
   * 下标是**真实结构下标** (删除命令用它做容器身份), 查找走**该容器的真实
   * 兄弟数组** (契约 §31.6) —— body 与 Section 是两个不同的兄弟序列。
   */
  private cursorAfterBlockRemoval(
    containerId: string,
    blockIdx: number,
  ): Partial<CursorState> | undefined {
    const siblings = this.pool.getChildren(containerId)
    for (const dir of [1, -1] as const) {
      for (let i = blockIdx + dir; i >= 0 && i < siblings.length; i += dir) {
        if (this.pool.nodes.get(siblings[i])?.type === 'paragraph') {
          return { paragraphPath: [this.doc.id, siblings[i]], offset: 0, visible: true }
        }
      }
    }
    return undefined
  }

  /**
   * 移动块级节点 (段落 / 表格 / 图片 / 分隔线 / **整个 Section**) 到另一个容器
   * 或位置 —— 契约 §31: 跨父移动此前**根本不存在**。
   *
   * 走 MoveBlockCommand (单命令, undo 原路移回)。非法移动 (目标是自己的子树,
   * 或跨父重复归属) 由 NodePool.moveChildTo 抛错 → 命令返回 null → **不产生
   * undo 条目**, 由返回值告诉调用方"没动"。
   *
   * @returns 是否实际移动
   */
  moveBlock(nodeId: string, toParentId: string, toIndex: number): boolean {
    if (!this.pool.nodes.has(nodeId)) return false
    // 目标父必须存在 —— pool.getChildren(未知父) 会抛, 不能让它炸进事件处理器
    if (toParentId !== this.doc.id && !this.pool.nodes.has(toParentId)) return false
    const before = this.pool.getChildren(toParentId).indexOf(nodeId)
    this.execCommand(new MoveBlockCommand(
      generateCommandId(), Date.now(), 'user', nodeId, toParentId, toIndex,
    ))
    // 同父同位置 = 无操作; 跨父或异位置 = 已移动
    const after = this.pool.getChildren(toParentId).indexOf(nodeId)
    return before !== after
  }

  /**
   * 把整个 Section 移到另一个容器的指定下标 (契约 §31.6) —— 目标是**真容器真下标**。
   *
   * 覆盖两类: `A → 成为 B 的子节` (toParentId = B 的 id) 与
   * `子节 → 移回父层` (toParentId = 父节 id 或文档根 id)。
   *
   * 已废弃的 `moveSection(sectionId, toIndex)` 被本方法取代 —— 那个旧签名硬编码
   * `doc.id` 作目标父, 对**嵌套**节会把它静默挪出到 body (语义陷阱, 且零调用者)。
   *
   * @returns 是否实际移动 (非法目标 / 节点不存在 → false 且不进 undo 栈)
   */
  moveSectionTo(sectionId: string, toParentId: string, toIndex: number): boolean {
    const node = this.pool.nodes.get(sectionId)
    if (!node || node.type !== 'section') return false
    // 目标父必须存在: moveBlock 会读 pool.getChildren(toParentId), 未知父会抛
    // (NodePool: "Parent ... not found") —— 那是编程错误不该静默, 但门面要先把
    // 它变成"用户点了没反应"而不是崩在事件处理器里。
    if (toParentId !== this.doc.id && !this.pool.nodes.has(toParentId)) return false
    return this.moveBlock(sectionId, toParentId, toIndex)
  }

  /**
   * 节上移/下移一个槽位 (与**同父的相邻兄弟**交换位置)。
   *
   * 兄弟可能是段落/表格/图片/分隔线/另一个节 —— 一律平等对待。
   * 边界检查**必须前置**: `NodePool.moveChildTo` 会做下标夹取, 于是"首位再上移"
   * 会夹成 no-op 却仍把命令压进 undo 栈 (MoveBlockCommand.forward 成功即返 patch),
   * 表现为"按了上移没动, 但 Ctrl+Z 多了一步"。
   */
  private moveBlockOneSlot(sectionId: string, dir: 1 | -1): boolean {
    const node = this.pool.nodes.get(sectionId)
    if (!node || node.type !== 'section') return false
    const parent = resolveBlockParent(sectionId, this.doc, this.pool)
    if (!parent) return false
    const siblings = this.pool.getChildren(parent.containerId)
    const target = parent.index + dir
    if (target < 0 || target >= siblings.length) return false // 已在首/末 → 不进 undo 栈
    return this.moveBlock(sectionId, parent.containerId, target)
  }

  /** 节上移一个槽位 (与同父前一兄弟交换)。已在首位 → false 且不进 undo 栈 */
  moveSectionUp(sectionId: string): boolean {
    return this.moveBlockOneSlot(sectionId, -1)
  }

  /** 节下移一个槽位 (与同父后一兄弟交换)。已在末位 → false 且不进 undo 栈 */
  moveSectionDown(sectionId: string): boolean {
    return this.moveBlockOneSlot(sectionId, 1)
  }

  getPresentationStyles(): PresentationStyleStore | null { return this.presentationStyles }

  // ================================================================
  // Section authoring 门面 (契约 §31.14)
  //
  // 全部实现落在命令层 / walker 组合, 此处只做"边界解析 + 薄转发":
  // 位置解析 (光标 / 锚点块 / 显式容器) 属边界, 命令保持哑 (同 RemoveNodesCommand)。
  // ================================================================

  /**
   * 插入一个 Section (契约 §31.14)。位置优先级:
   *
   *   1. `containerId` + `index` —— 显式指定真容器真下标 (大纲面板路径)
   *   2. `afterBlockId` —— 插在该块**之后**, 容器由 `resolveBlockParent` 反查
   *   3. 缺省 —— 插在**光标所在块**之后 (右键菜单路径)
   *
   * 目标容器必须是 body 或另一个 Section (§31.13); 落在 cell / 页眉页脚里一律
   * **显式拒绝** (返回 null), 不做静默近似。
   *
   * `withInitialParagraph` 默认 true (编辑器 UX: 建完立刻有可落 caret 的位置);
   * 显式 false 即得**合法空节** —— 这与"模型允许 children=[]"是两件事。
   *
   * @returns 新节 id; 被拒时 null (不进 undo 栈)
   */
  insertSection(opts: {
    afterBlockId?: string
    containerId?: string
    index?: number
    withInitialParagraph?: boolean
    sectionCode?: string
  } = {}): string | null {
    const target = this.resolveSectionInsertTarget(opts)
    if (!target) return null
    const cmd = new InsertSectionCommand(
      generateCommandId(), Date.now(), 'user',
      target.containerId, target.index, {
        withInitialParagraph: opts.withInitialParagraph,
        sectionCode: opts.sectionCode,
      } satisfies InsertSectionOpts,
    )
    this.execCommand(cmd)
    return cmd.sectionId
  }

  /** 解析插入节的 (真容器, 真下标); 无法在合法位置插入时返回 null */
  private resolveSectionInsertTarget(opts: {
    afterBlockId?: string
    containerId?: string
    index?: number
  }): { containerId: string; index: number } | null {
    // 1. 显式容器 + 下标
    if (opts.containerId !== undefined && opts.index !== undefined) {
      const ok = opts.containerId === this.doc.id
        || this.pool.nodes.get(opts.containerId)?.type === 'section'
      return ok ? { containerId: opts.containerId, index: Math.max(0, opts.index) } : null
    }

    // 2. 锚点块之后 (锚点可以是任意块级节点, 包括另一个节)
    if (opts.afterBlockId !== undefined) {
      const parent = resolveBlockParent(opts.afterBlockId, this.doc, this.pool)
      return parent ? { containerId: parent.containerId, index: parent.index + 1 } : null
    }

    // 3. 光标所在段落之后 (R2 定位真容器)
    const cursorParaId = this.store.state.runtime.cursor.paragraphPath[
      this.store.state.runtime.cursor.paragraphPath.length - 1
    ]
    if (!cursorParaId) return null
    const region = resolveParagraphRegion(cursorParaId, this.doc, this.pool)
    if (!region || (region.type !== 'body' && region.type !== 'section')) return null
    return { containerId: region.containerId, index: region.index + 1 }
  }

  /**
   * 在指定节**内部末尾**插入一个子节 (大纲面板「插入子节」)。
   * 目标节不存在或不是节 → false。
   */
  insertChildSection(sectionId: string, opts: InsertSectionOpts = {}): string | null {
    const sec = this.pool.nodes.get(sectionId)
    if (!sec || sec.type !== 'section') return null
    return this.insertSection({
      containerId: sectionId,
      index: this.pool.getChildren(sectionId).length,
      withInitialParagraph: opts.withInitialParagraph,
      sectionCode: opts.sectionCode,
    })
  }

  /**
   * 选中一个 Section (契约 §31.14) —— 画布上的结构选中, 与文本选区**互斥**。
   *
   * 顺序固定, 不可颠倒:
   *   ① 先把光标落到该节内首个段落 (空节 → 折叠为空路径) 并折叠文本选区
   *   ② 再写 `selectedSectionId`
   *
   * 这样任何时刻"选中的节"与"光标所在处"必然一致; 而 `EditorStore.setCursor`
   * 内的唯一清零点保证之后任何光标移动都会自动解除选中 —— 状态不会发散。
   *
   * 传 null 清除选中 (不动光标)。
   */
  selectSection(sectionId: string | null): void {
    if (sectionId !== null && this.pool.nodes.get(sectionId)?.type !== 'section') {
      this.store.setSelectedSectionId(null)
      return
    }
    if (sectionId !== null) {
      const anchor = this.firstParagraphInSection(sectionId)
      const path = anchor ? [this.doc.id, anchor] : []
      this.store.setCursor({ paragraphPath: path, offset: 0, visible: true })
      this.store.setSelection({
        anchor: { paragraphPath: [...path], offset: 0, visible: false },
        focus: { paragraphPath: [...path], offset: 0, visible: false },
        active: false, granularity: 'character',
      })
    }
    this.store.setSelectedSectionId(sectionId)
    this.draw.render(this.pool, this.store.state.runtime)
  }

  /** 当前选中的节 id, 无则 null */
  getSelectedSectionId(): string | null { return this.store.state.selectedSectionId }

  /** 节内首个段落 id (前序深搜); 空节 → null */
  private firstParagraphInSection(sectionId: string): string | null {
    const stack = [...this.pool.getChildren(sectionId)]
    const seen = new Set<string>()
    while (stack.length > 0) {
      const id = stack.shift()!
      if (seen.has(id)) continue
      seen.add(id)
      const node = this.pool.nodes.get(id)
      if (!node) continue
      if (node.type === 'paragraph') return id
      const children = (node as { children?: readonly string[] }).children
      if (children) stack.push(...children)
    }
    return null
  }

  /**
   * 写节代码 (契约 §31.14)。空串/纯空白 = **清除**该字段 (真删键, 非写 undefined)。
   *
   * 边界归一化在此处完成, 命令本身不校验 (§7.8 与 setDocumentMetadata 同则)。
   *
   * @returns 是否真的发出了命令 (节点不存在/不是节 → false)
   */
  setSectionCode(sectionId: string, code?: string): boolean {
    const node = this.pool.nodes.get(sectionId)
    if (!node || node.type !== 'section') return false
    const trimmed = code?.trim()
    const next = trimmed === undefined || trimmed === '' ? undefined : trimmed
    this.execCommand(new UpdateSectionCommand(
      generateCommandId(), Date.now(), 'user', sectionId, next,
    ))
    return true
  }

  /** 读节代码 (供对话框预填); 非节或不存在 → undefined */
  getSectionCode(sectionId: string): string | undefined {
    const node = this.pool.nodes.get(sectionId) as { type?: string; sectionCode?: string } | undefined
    return node?.type === 'section' ? node.sectionCode : undefined
  }

  /**
   * 全部节 + 层级 + 代码 (W4 `sectionsOf` + R1 `sectionOf` 的组合投影)。
   * 供大纲面板与画布叠加层读取 —— 不新写遍历 (契约 §31.14)。
   */
  listSections(): SectionTreeEntry[] {
    return sectionTreeOf(this.doc, this.pool)
  }

  /** 某个节的分段矩形 (每页一段; 空节 → []) */
  getSectionClientRects(sectionId: string): import('./render/Draw').SectionPageRect[] {
    return this.draw.getSectionClientRects(sectionId)
  }

  /** 全部节的分段矩形 (叠加层每帧只调这一个, 一次扫描算完) */
  getAllSectionClientRects(): Map<string, import('./render/Draw').SectionPageRect[]> {
    return this.draw.getAllSectionClientRects()
  }

  /**
   * Section 结构显示开关 (契约 §31.14) —— 纯 UI 叠加层开关。
   *
   * 刻意**不像 setShowInvisible 那样镜像到 Draw / 触发 draw.render**: 它只影响
   * DOM 叠加层, Canvas 永远不画节结构 (这正是不影响分页的保证)。
   * 关掉它, Section 的结构/命令/选区/序列化/历史全部照常。
   */
  setShowSectionStructure(show: boolean): void { this.store.setShowSectionStructure(show) }
  getShowSectionStructure(): boolean { return this.store.state.runtime.view.showSectionStructure }

  /** 序列化文档为 JSON 字符串 (含全部节点 payload, 供保存/自动保存使用) */
  getSerializedDocument(): string {
    // 插件 beforeSave 钩子 (契约 §12): 序列化前给插件一次变换机会。
    // 只影响**产物**, 不回写 this.doc —— 插件不应借保存路径改运行时文档。
    const outDoc = this.pluginManager.getHook().emitBeforeSave(this.doc)
    return serializeDocument(outDoc, this.pool, {
      templateDefinitions: this.templateDefinitions ?? undefined,
      presentationStyles: this.presentationStyles ?? undefined,
    })
  }
  /** 读取文档级元数据 (契约 §7.7) — 供文档属性对话框展示 */
  getDocumentMetadata(): DocumentMetadata | undefined {
    return this.doc.metadata
  }
  /**
   * 设置文档级元数据 (契约 §7.7) — 经 UpdateDocumentPropertiesCommand。
   * 整体替换语义: 传入「编辑后的完整 DocumentMetadata」, undefined/空对象 → 删除。
   * 输入必须已是合法 metadata (边界层已 normalize), 命令本身不校验 (§7.8)。
   */
  setDocumentMetadata(metadata?: DocumentMetadata): void {
    this.execCommand(new UpdateDocumentPropertiesCommand(
      generateCommandId(), Date.now(), 'user', metadata,
    ))
  }
  /** 读取文档标题 (契约 §7.7) — 供文档属性对话框展示 */
  getDocumentTitle(): string {
    return this.doc.title
  }
  /** 设置文档标题 (契约 §7.7) — 经 UpdateDocumentTitleCommand */
  setDocumentTitle(title: string): void {
    this.execCommand(new UpdateDocumentTitleCommand(
      generateCommandId(), Date.now(), 'user', title,
    ))
  }
  /**
   * 原子应用文档属性 (标题 + 元数据) — 文档属性对话框「应用」的唯一提交点。
   *
   * 标题 → UpdateDocumentTitleCommand, 元数据 → UpdateDocumentPropertiesCommand,
   * 二者经 beginMacro/endMacro 合并为单个 undo 单元 (RULE 11): 一次「应用」
   * 对应一次 Ctrl+Z。标题与元数据均无实际变化时 (metadataEquals) 不产生任何命令。
   * 输入 metadata 必须已是边界层经 normalizeDocumentMetadata 规范化后的合法值。
   */
  applyDocumentProperties(title: string, metadata?: DocumentMetadata): void {
    const titleChanged = title !== this.doc.title
    const metadataChanged = !metadataEquals(this.doc.metadata, metadata)
    if (!titleChanged && !metadataChanged) return
    this.commandManager.beginMacro()
    if (titleChanged) this.setDocumentTitle(title)
    if (metadataChanged) this.setDocumentMetadata(metadata)
    this.commandManager.endMacro()
  }
  setDocument(
    doc: DocumentTree,
    nodes?: Map<string, BaseNode>,
    stores?: { templateDefinitions?: TemplateDefinitionStore; presentationStyles?: PresentationStyleStore; dictionaries?: DictionaryProvider },
  ): void {
    // 插件 afterLoad 钩子 (契约 §12)。签名返回「变换后的文档」, 故落点必须在
    // **构建 NodePool 之前** —— 池一旦建好, 再换文档就会与池不一致。
    // (插件的 install/enable 语义清晰, 但本钩子的时机由这里定义。)
    doc = this.pluginManager.getHook().emitAfterLoad(doc)

    // 确保 header/footer 字段存在 (兼容旧版文档数据)
    if (!doc.header) doc.header = []
    if (!doc.footer) doc.footer = []

    // 文档进入引擎的唯一咽喉 (API / 文件导入 / 模板都走这里)。
    // 坏数据在这儿被兜住: 回落到空白文档 + 上报, 而不是让异常冒到调用方 ——
    // 那正是"一次异常拖垮整份病历"的来源 (ErrorRecovery Level 3)。
    // 回落用的空白文档由 createDocument() 现造, **不另抄一份默认值**: 抄一份
    // 就等于给 DocumentModel 的默认形状留了第二个会漂移的事实源。
    const loaded = safeLoadDocument(
      () => ({ doc, result: loadDocumentFromObject(doc, { extraNodes: nodes }) }),
      () => {
        const blank = createDocument(doc.title || locale.t('doc.recovered'))
        return { doc: blank, result: loadDocumentFromObject(blank) }
      },
    )
    doc = loaded.value.doc
    const loadResult = loaded.value.result

    this.doc = doc
    // 旧文档的在途 AI 请求必须取消: 迟到的响应不得落到新文档上 (documentId +
    // stale guard 是第二道防线, 但取消是第一道)。
    this.ai.cancel()
    // EditorStore.document 是 canonical DocumentTree 的**引用视图** (契约 §7.2):
    // 唯一写入方就是这里 — 换文档时必须替换引用, 否则 UI 侧读到上一份文档。
    this.store.setDocument(doc)
    this.store.setDocumentTitle(doc.title)
    this.pool = loadResult.pool
    // 优先级: 显式 stores (外部模板路径) > 加载器从 doc 顶层字段读回 (引擎序列化格式, 契约 §12.1)
    this.templateDefinitions = stores?.templateDefinitions ?? loadResult.templateDefinitions ?? null
    this.presentationStyles = stores?.presentationStyles ?? loadResult.presentationStyles ?? null
    // dictionaries 是 runtime-only 候选源, **不在** document artifact 里 (契约
    // §12.6.4: 只有 id 引用随 ElementFormat 持久化)。因此它没有「从 doc 读回」
    // 这条兜底路径, 不能用 `?? null`: 那样每次换文档都会把已注入的 provider 抹掉
    // (React 边界调 setDocument(doc) 时不传 stores)。仅在显式传入时替换。
    if (stores?.dictionaries !== undefined) this.dictionaries = stores.dictionaries
    this.draw.setDocument(doc, this.pool, this.presentationStyles, this.templateDefinitions)
    // 批注视图态随文档切换同步 (契约 §12.14): 选中线程属于上一份文档, 必须清空;
    // 强调开关是视图态, 跨文档沿用 store 当前值。
    this.activeCommentThreadId = null
    this.draw.setActiveCommentThread(null)
    this.draw.showCommentMarks = this.store.state.runtime.view.showCommentMarks
    this.relayout()

    // 自动应用文档水印 (R70) — 用 document 域类型直接读取, 契约 §12.4。
    // 必须显式 else 清除: 水印是 document content (§12.4), 换到无水印文档时
    // 若不清除, 上一份文档的水印会留在渲染器上 (watermarkConfig 是渲染守卫)。
    this.draw.setWatermark(doc.pageSetup?.watermark ?? null)

    this.store.setCursor({ paragraphPath: initialCursorParaPath(doc, this.pool), offset: 0, visible: true })
    this.draw.render(this.pool, this.store.state.runtime)
    this.notifyListeners('contentChange', doc)
  }

  /**
   * 注入/替换外部码表候选源 (契约 §12.6.4 注入缝)。
   *
   * 由 platform/UI 在 Editor 构造后调用 —— 候选在边界预解析, 引擎值写入
   * 路径只做同步查找 (VR-7)。传 null 显式清空 (退回全部自由文本)。
   *
   * 候选是 runtime-only 状态且 owner 在文档之外: setDocument 换文档**不会**
   * 重置它, 只有再次调用本方法才替换 (见 setDocument 处的注释)。
   */
  setDictionaries(provider: DictionaryProvider | null): void {
    this.dictionaries = provider
  }

  /**
   * 确保页眉/页脚区域至少有一个段落 (无则创建)
   * 返回第一个段落 ID
   *
   * @param pageNumber 目标页 (1-based) — 决定生效变体 (契约 §7.9);
   *                   缺省用当前编辑目标页 + 1
   */
  ensureHeaderFooterParagraph(section: 'header' | 'footer', pageNumber?: number): string {
    const page = pageNumber ?? this.getHeaderFooterEditPageIndex() + 1
    const variant = resolveVariantForPage(this.doc, page)
    const arr = ensureHfArray(this.doc, section, variant)
    if (arr.length > 0) return arr[0]

    // 经 Command 创建段落 (RULE 4), 命令同步写回对应的变体数组
    this.commandManager.execute(new EnsureHeaderFooterParagraphCommand(
      generateCommandId(), Date.now(), 'user', section, variant,
    ))
    return arr[0]
  }

  /**
   * 在光标位置插入域代码 (TASK-471)
   * 用于页眉页脚工具栏"插入页码"/"插入日期"等
   */
  insertFieldCode(fieldType: FieldType): void {
    const cursor = this.store.state.runtime.cursor
    if (cursor.paragraphPath.length === 0) return

    this.commandManager.execute(new InsertInlineNodeCommand(
      generateCommandId(), Date.now(), 'user',
      cursor.paragraphPath, cursor.offset,
      () => createFieldNode(fieldType),
    ))
  }

  /** 在光标所在段落后插入分隔线 (TASK-462) */
  insertSeparator(): void {
    const cursor = this.store.state.runtime.cursor
    if (cursor.paragraphPath.length === 0) return

    this.commandManager.execute(new InsertBlockCommand(
      generateCommandId(), Date.now(), 'user',
      cursor.paragraphPath,
      (pool) => {
        const sep = createSeparatorNode()
        pool.addNode(sep)
        return sep
      },
      { withTrailingParagraph: true, moveCursorToTrailing: true },
    ))
  }

  /** 在光标位置插入脚注引用 + 脚注内容 (R31, Ctrl+Alt+F) */
  insertFootnote(): void {
    const cursor = this.store.state.runtime.cursor
    if (cursor.paragraphPath.length === 0) return

    this.commandManager.execute(new InsertFootnoteCommand(
      generateCommandId(), Date.now(), 'user',
      cursor.paragraphPath, cursor.offset,
      (pool) => {
        const fnContent = createFootnoteContent('')
        const contentText = createTextNode('')
        const contentPara = createParagraph([contentText.id])
        fnContent.children = [contentPara.id]
        pool.addNode(fnContent)
        pool.addNode(contentText)
        pool.addNode(contentPara)
        return fnContent
      },
      (fnContentId) => createFootnoteRef(fnContentId),
    ))
  }

  /** 在光标位置插入图片 (TASK-447), dataUrl 为 base64 或 blob URL */
  insertImage(dataUrl: string, naturalW?: number, naturalH?: number): void {
    const cursor = this.store.state.runtime.cursor
    if (cursor.paragraphPath.length === 0) return

    this.commandManager.execute(new InsertImageCommand(
      generateCommandId(), Date.now(), 'user',
      cursor.paragraphPath, cursor.offset, dataUrl, naturalW, naturalH,
    ))
  }

  /** 在光标位置后插入表格 (R83) */
  insertTable(rows: number, cols: number): void {
    const cursor = this.store.state.runtime.cursor
    if (cursor.paragraphPath.length === 0) return

    this.commandManager.execute(new InsertBlockCommand(
      generateCommandId(), Date.now(), 'user',
      cursor.paragraphPath,
      (pool) => {
        const tableId = generateCommandId()
        const colWidth = 100 / Math.max(cols, 1)
        const rowIds: string[] = []

        for (let r = 0; r < rows; r++) {
          const rowId = generateCommandId()
          const cellIds: string[] = []
          for (let c = 0; c < cols; c++) {
            const cellId = generateCommandId()
            const text = createTextNode('')
            const para = createParagraph([text.id])
            pool.addNode(text)
            pool.addNode(para)
            pool.addNode({
              type: 'cell' as const, id: cellId,
              children: [para.id],
              colspan: 1, rowspan: 1,
            } as unknown as BaseNode)
            cellIds.push(cellId)
          }
          pool.addNode({
            type: 'row' as const, id: rowId,
            children: cellIds, height: 24,
          } as unknown as BaseNode)
          rowIds.push(rowId)
        }

        pool.addNode({
          type: 'table' as const, id: tableId,
          columns: Array.from({ length: cols }, () => ({ width: colWidth, mode: 'percentage' as const })),
          children: rowIds,
        } as unknown as BaseNode)
        return pool.nodes.get(tableId) as BaseNode
      },
      { withTrailingParagraph: true, moveCursorToTrailing: false },
    ))
  }

  /** 选中表格单元格 (供鼠标点击使用) — 同时启动单格框选 */
  selectTableCell(tableId: string, row: number, col: number): void {
    if (this._selectedTableId === tableId && this._selectedCellRow === row && this._selectedCellCol === col) {
      // 再次点击同一单元格 → 清除选择
      this.clearTableSelection()
    } else {
      this._selectedTableId = tableId; this._selectedCellRow = row; this._selectedCellCol = col
      // 同步框选为单格 (网格坐标)
      const gp = getCellGridPosition(this.pool, tableId, row, col)
      if (gp) this.startCellBoxSelection(tableId, gp.row, gp.col)
      else this.draw.render(this.pool, this.store.state.runtime)
    }
  }

  /** 开始框选 (锚点 = 起点, 单格) */
  startCellBoxSelection(tableId: string, row: number, col: number): void {
    this._cellRange = { tableId, startRow: row, startCol: col, endRow: row, endCol: col }
    this.syncCellSelection()
  }

  /** 扩展框选终点到 (row, col) (网格坐标) */
  extendCellBoxSelection(tableId: string, row: number, col: number): void {
    if (!this._cellRange || this._cellRange.tableId !== tableId) return
    this._cellRange.endRow = row
    this._cellRange.endCol = col
    this.syncCellSelection()
  }

  /** 清除表格选择 (焦点 cell + 框选) */
  clearTableSelection(): void {
    this._selectedTableId = null; this._selectedCellRow = -1; this._selectedCellCol = -1
    this._cellRange = null
    this.draw.cellSelection = null
    this.draw.render(this.pool, this.store.state.runtime)
  }

  /**
   * 单元格框选矩形 (交互层读: 合并/拆分/增删行列都在 Editor 内部消费它)。
   * 注: 表格的"当前选中表/行/列"不再对外暴露 —— UI 一律读
   * resolveContextAt() 的 cellPosition 快照 (与右键菜单同源)。
   */
  get cellRange(): CellRange | null { return this._cellRange }

  /**
   * 选中整张表 (契约 §31.3.1)。复用 cellRange 全网格做视觉,
   * 不新增第二套选择画法。返回是否真的选中。
   */
  selectWholeTable(tableId: string): boolean {
    const table = this.pool.nodes.get(tableId)
    if (!table || table.type !== NodeType.TABLE) return false
    const grid = buildCellGrid(this.pool, tableId)
    if (grid.numRows <= 0 || grid.numCols <= 0) return false
    this._selectedTableId = tableId
    this._selectedCellRow = 0
    this._selectedCellCol = 0
    this._cellRange = {
      tableId, startRow: 0, startCol: 0,
      endRow: grid.numRows - 1, endCol: grid.numCols - 1,
    }
    this.documentSelected = false
    this.draw.documentSelected = false
    this.blockCaret = null
    this.draw.blockCaret = null
    this.store.updateSelection({ active: false })
    this.syncCellSelection()
    return true
  }

  /** 整表被选中时返回 tableId; 单格/矩形框选返回 null (契约 §31.3.1) */
  getWholeTableSelection(): string | null {
    if (!this._cellRange) return null
    const grid = buildCellGrid(this.pool, this._cellRange.tableId)
    if (grid.numRows <= 0 || grid.numCols <= 0) return null
    const r = normalizeRange(this._cellRange)
    return r.r0 === 0 && r.c0 === 0 && r.r1 === grid.numRows - 1 && r.c1 === grid.numCols - 1
      ? this._cellRange.tableId
      : null
  }

  /** 正文是否处于「全选整篇」的块级选择态 (契约 §31.3.1) */
  isDocumentSelected(): boolean { return this.documentSelected }

  /** 删除整表选择 — Delete/Backspace 在整表选中时调用 */
  deleteSelectedTable(): boolean {
    const tableId = this.getWholeTableSelection()
    if (!tableId) return false
    this.clearTableSelectionState()
    const ok = this.deleteNode(tableId)
    this.draw.render(this.pool, this.store.state.runtime)
    return ok
  }

  /**
   * 删除正文全部块 (Ctrl+A 全选后 Delete/Backspace, 契约 §31.3.1)。
   * 一个 RemoveNodesCommand → 一次撤销; body 被删空时同一命令内补空段落。
   */
  deleteDocumentContent(): boolean {
    const ids = [...this.pool.getChildren(this.doc.id)]
    if (ids.length === 0) return false
    this.documentSelected = false
    this.draw.documentSelected = false
    this.blockCaret = null
    this.draw.blockCaret = null
    this.clearTableSelectionState()
    this.execCommand(new RemoveNodesCommand(
      generateCommandId(), Date.now(), 'user',
      [{ container: { kind: 'body' }, nodeIds: ids }],
      undefined,
      { ensureBodyParagraph: true },
    ))
    this.draw.render(this.pool, this.store.state.runtime)
    return true
  }

  /** 当前表外光标 (副本; 契约 §31.3.1) */
  getBlockCaret(): BlockCaret | null {
    return this.blockCaret ? { ...this.blockCaret } : null
  }

  /** 设置/清除表外光标 — 只画插入点, 不改文档结构 */
  setBlockCaret(caret: BlockCaret | null): void {
    if (caret) {
      const node = this.pool.nodes.get(caret.blockId)
      if (!node || node.type !== NodeType.TABLE) return
      // 块级选择让位给表外光标; 先清 (它会一并清 documentSelected/旧 blockCaret)
      this.clearTableSelectionState()
      this.store.updateSelection({ active: false })
    }
    this.blockCaret = caret ? { ...caret } : null
    this.draw.blockCaret = this.blockCaret ? { ...this.blockCaret } : null
    this.draw.render(this.pool, this.store.state.runtime)
  }

  clearBlockCaret(): void {
    if (!this.blockCaret) return
    this.blockCaret = null
    this.draw.blockCaret = null
    this.draw.render(this.pool, this.store.state.runtime)
  }

  /** 清除全部块级选择/表外光标 (键盘/点击切换时调用; 契约 §31.3.1) */
  clearBlockSelection(): void {
    const had = this.documentSelected || this.blockCaret !== null || this._cellRange !== null ||
      this.rowEndCaret !== null
    this.documentSelected = false
    this.draw.documentSelected = false
    this.blockCaret = null
    this.draw.blockCaret = null
    this.rowEndCaret = null
    this.draw.rowEndCaret = null
    this._selectedTableId = null
    this._selectedCellRow = -1
    this._selectedCellCol = -1
    this._cellRange = null
    this.draw.cellSelection = null
    if (had) this.draw.render(this.pool, this.store.state.runtime)
  }

  /**
   * 块级选择被文字输入替换 (契约 §31.3.1):
   * 删全文/整表 + 插入字符合并为一个 macro = 一次撤销。
   */
  replaceBlockSelectionWithText(text: string): boolean {
    const documentSelected = this.documentSelected
    const wholeTable = this.getWholeTableSelection()
    if (!documentSelected && !wholeTable) return false
    this.commandManager.beginMacro()
    try {
      if (documentSelected) this.deleteDocumentContent()
      else if (wholeTable) this.deleteSelectedTable()
      const cur = this.store.state.runtime.cursor
      if (cur.paragraphPath.length > 0 && text.length > 0) {
        this.execCommand(new InsertTextCommand(
          generateCommandId(), Date.now(), 'user', cur.paragraphPath, cur.offset, text,
        ))
      }
    } finally {
      this.commandManager.endMacro()
    }
    return true
  }

  /**
   * 物化表外光标: 在表格真实容器的前/后插入一个空段落并把光标落进去。
   * 只在用户真正输入 (字符/Enter) 时调用 — 点击本身不建节点 (契约 §31.3.1)。
   */
  materializeBlockCaret(): boolean {
    const caret = this.blockCaret
    if (!caret) return false
    const parent = resolveBlockParent(caret.blockId, this.doc, this.pool)
    if (!parent) return false
    const container = parent.kind === 'section'
      ? { kind: 'section' as const, sectionId: parent.containerId }
      : { kind: 'body' as const }
    const index = caret.side === 'before' ? parent.index : parent.index + 1
    this.blockCaret = null
    this.draw.blockCaret = null
    this.execCommand(new InsertEmptyParagraphAtCommand(
      generateCommandId(), Date.now(), 'user', container, index,
    ))
    return true
  }

  /** 表格的分页 client 矩形 (悬浮手柄的几何来源, 契约 §31.3.1) */
  getTableClientRects(): Map<string, import('./render/Draw').TableClientRect> {
    return this.draw.getTableClientRects()
  }

  /**
   * 在指定块之前插入一个空段落并把光标落进去 (Word 首格回车, 契约 §31.3.1)。
   * 走 InsertEmptyParagraphAtCommand —— 可撤销, 只改真实容器的下标。
   */
  insertEmptyParagraphBeforeBlock(blockId: string): boolean {
    const parent = resolveBlockParent(blockId, this.doc, this.pool)
    if (!parent) return false
    const container = parent.kind === 'section'
      ? { kind: 'section' as const, sectionId: parent.containerId }
      : { kind: 'body' as const }
    this.execCommand(new InsertEmptyParagraphAtCommand(
      generateCommandId(), Date.now(), 'user', container, parent.index,
    ))
    return true
  }

  /**
   * 在指定块之后插入一个空段落并把光标落进去 (表格末行行尾回车, 契约 §31.3.1)。
   * 块不在 body/Section (如嵌套表在 cell 内) → false, 调用方自行降级。
   */
  insertEmptyParagraphAfterBlock(blockId: string): boolean {
    const parent = resolveBlockParent(blockId, this.doc, this.pool)
    if (!parent) return false
    const container = parent.kind === 'section'
      ? { kind: 'section' as const, sectionId: parent.containerId }
      : { kind: 'body' as const }
    this.execCommand(new InsertEmptyParagraphAtCommand(
      generateCommandId(), Date.now(), 'user', container, parent.index + 1,
    ))
    return true
  }

  /** 同步框选到 Draw + 重渲染 */
  private syncCellSelection(): void {
    this.draw.cellSelection = this._cellRange ? { ...this._cellRange } : null
    this.draw.render(this.pool, this.store.state.runtime)
  }

  /**
   * 列宽拖拽参考线 (draw-time overlay 交互态, 契约 §7.2)
   *
   * 不进 DocumentModel、不进命令 — 拖动中每次 mousemove 只更新此交互态。
   * @param render false = 只写字段不重渲染 (提交前清线, 由命令链负责那一次重绘)
   */
  setColumnResizeGuide(
    guide: { pageIndex: number; x: number; top: number; bottom: number } | null,
    render = true,
  ): void {
    this.draw.columnResizeGuide = guide ? { ...guide } : null
    if (render) this.draw.render(this.pool, this.store.state.runtime)
  }

  /**
   * 提交列宽调整 (列 colIndex 与 colIndex+1 之间, 单位 px)
   *
   * RULE 4: 列宽是文档内容 → 经 TableStructureCommand (快照包含 columns, undo 精确还原
   * mode/width)。一次手势至多一条命令 (C4): 宽度未变时 resizeColumn 返回 false →
   * 命令 null → 不入 undo 栈。
   */
  resizeTableColumn(tableId: string, colIndex: number, leftWidth: number, rightWidth: number): void {
    this.commandManager.execute(new TableStructureCommand(
      generateCommandId(), Date.now(), 'user', tableId,
      (pool) => resizeColumn(pool, tableId, colIndex, leftWidth, rightWidth),
    ))
  }

  /** 合并选中的相邻单元格 (单格右合并 / 框选矩形合并) */
  mergeSelectedCells(): void {
    // 框选多格 → 矩形合并
    if (this._cellRange && (this._cellRange.startRow !== this._cellRange.endRow || this._cellRange.startCol !== this._cellRange.endCol)) {
      this.mergeSelectedRange(this._cellRange)
      return
    }
    if (!this._selectedTableId || this._selectedCellRow < 0 || this._selectedCellCol < 0) return
    const tableId = this._selectedTableId
    const rowIdx = this._selectedCellRow
    const colIdx = this._selectedCellCol

    this.commandManager.execute(new TableStructureCommand(
      generateCommandId(), Date.now(), 'user', tableId,
      (pool) => mergeAdjacentCells(pool, tableId, rowIdx, colIdx),
    ))
    this.clearTableSelectionState()
  }

  /** 合并框选矩形为一个单元格 (colspan×rowspan) */
  mergeSelectedRange(range: CellRange): void {
    const tableId = range.tableId

    this.commandManager.execute(new TableStructureCommand(
      generateCommandId(), Date.now(), 'user', tableId,
      (pool) => mergeRange(pool, tableId, range),
    ))
    this.clearTableSelectionState()
  }

  /** 拆分合并的单元格 (支持 colspan 水平拆分 / rowspan 垂直拆分) */
  splitSelectedCell(): void {
    if (!this._selectedTableId || this._selectedCellRow < 0 || this._selectedCellCol < 0) return
    const tableId = this._selectedTableId
    const rowIdx = this._selectedCellRow
    const colIdx = this._selectedCellCol

    this.commandManager.execute(new TableStructureCommand(
      generateCommandId(), Date.now(), 'user', tableId,
      (pool) => splitCell(pool, tableId, rowIdx, colIdx),
    ))
    this.clearTableSelectionState()
  }

  /** 插入行 (选中单元格下方) */
  insertTableRow(): void {
    if (!this._selectedTableId || this._selectedCellRow < 0) return
    const tableId = this._selectedTableId
    const rowIdx = this._selectedCellRow
    this.commandManager.execute(new TableStructureCommand(
      generateCommandId(), Date.now(), 'user', tableId,
      (pool) => { insertRow(pool, tableId, rowIdx); return true },
    ))
    this.clearTableSelectionState()
  }

  /** 在选中单元格上方插入行 (第一行上方也可用) */
  insertTableRowAbove(): void {
    if (!this._selectedTableId || this._selectedCellRow < 0) return
    this.insertTableRowAboveAt(this._selectedTableId, this._selectedCellRow)
  }

  /** 在指定行上方插入行 (tableId + 表行下标) — 右键菜单/工具栏复用 */
  insertTableRowAboveAt(tableId: string, row: number): void {
    this.commandManager.execute(new TableStructureCommand(
      generateCommandId(), Date.now(), 'user', tableId,
      (pool) => { insertRowBefore(pool, tableId, row); return true },
    ))
    this.clearTableSelectionState()
  }

  /**
   * 在指定行**下方**插入一行并把光标落到新行首格 (行尾回车, 契约 §31.3.1)。
   * 返回是否执行 (表不存在 → false)。
   */
  insertTableRowBelowAt(tableId: string, row: number): boolean {
    if (!this.pool.nodes.has(tableId)) return false
    this.commandManager.execute(new TableStructureCommand(
      generateCommandId(), Date.now(), 'user', tableId,
      (pool) => { insertRow(pool, tableId, row); return true },
    ))
    this.clearTableSelectionState()
    this.placeCaretInTableRow(tableId, row + 1)
    return true
  }

  /** 某行是否是表格最后一行 (行尾回车分行用, 契约 §31.3.1) */
  isTableLastRow(tableId: string, rowIndex: number): boolean {
    const rows = this.pool.getChildren(tableId)
    return rows.length > 0 && rowIndex >= rows.length - 1
  }

  /** 把光标落到表格第 rowIndex 行首格的首个段落 */
  private placeCaretInTableRow(tableId: string, rowIndex: number): void {
    const rowId = this.pool.getChildren(tableId)[rowIndex]
    const cellId = rowId ? this.pool.getChildren(rowId)[0] : undefined
    if (!cellId) return
    const paraId = this.pool.getChildren(cellId)
      .find(id => this.pool.nodes.get(id)?.type === NodeType.PARAGRAPH)
    if (!paraId) return
    const path = [this.doc.id, paraId]
    this.store.setCursor({ paragraphPath: path, offset: 0, visible: true })
    this.store.setSelection({
      anchor: { paragraphPath: [...path], offset: 0, visible: false },
      focus: { paragraphPath: [...path], offset: 0, visible: false },
      active: false,
      granularity: 'character',
    })
    this.draw.render(this.pool, this.store.state.runtime)
  }

  /** 删除选中单元格所在行 */
  deleteTableRow(): void {
    if (!this._selectedTableId || this._selectedCellRow < 0) return
    this.deleteTableRowAt(this._selectedTableId, this._selectedCellRow)
  }

  /** 删除指定行 (tableId + 行下标) — 右键菜单/工具栏复用 (RULE 4: 经 TableStructureCommand) */
  deleteTableRowAt(tableId: string, row: number): void {
    this.commandManager.execute(new TableStructureCommand(
      generateCommandId(), Date.now(), 'user', tableId,
      (pool) => { deleteRow(pool, tableId, row); return true },
    ))
    this.clearTableSelectionState()
  }

  // ---- 可增长表 (契约 §12.9, PRD F8.2) ----

  /** 该表是否声明了「填写时可增长」; 非表格 / 未知 id → false */
  isTableGrowable(tableId: string): boolean {
    const t = this.pool.nodes.get(tableId) as Table | undefined
    return t?.type === NodeType.TABLE && t.dynamicRows === true
  }

  /** 切换「填写时可增长」(文档内容变更 → 经命令, 契约 §12.9) */
  setTableGrowable(tableId: string, growable: boolean): void {
    this.commandManager.execute(new SetTableGrowableCommand(
      generateCommandId(), Date.now(), 'user', tableId, growable,
    ))
  }

  /**
   * 追加一行到可增长表末尾 (契约 §12.9) —— 克隆最后一行的结构**含控件**。
   *
   * 非可增长表由命令层拒绝, 不产生 undo 条目; 表为空 (无源行) 同样拒绝。
   * 克隆出的控件是**新节点**且 value 为空, 且 single 唯一性控件不克隆。
   */
  appendTableRow(tableId: string): void {
    this.commandManager.execute(new AppendTableRowCommand(
      generateCommandId(), Date.now(), 'user', tableId,
    ))
  }

  /** 文档中全部「可增长」表的 id (供填写态叠加层渲染「+ 添加行」入口) */
  listGrowableTables(): string[] {
    const ids: string[] = []
    for (const [id, node] of this.pool.nodes) {
      if (node.type === NodeType.TABLE && (node as Table).dynamicRows === true) ids.push(id)
    }
    return ids
  }

  /** 插入列 (选中单元格右侧) */
  insertTableColumn(): void {
    if (!this._selectedTableId || this._selectedCellRow < 0 || this._selectedCellCol < 0) return
    const gp = getCellGridPosition(this.pool, this._selectedTableId, this._selectedCellRow, this._selectedCellCol)
    if (!gp) return
    const tableId = this._selectedTableId
    const colIdx = gp.col
    this.commandManager.execute(new TableStructureCommand(
      generateCommandId(), Date.now(), 'user', tableId,
      (pool) => { insertColumn(pool, tableId, colIdx); return true },
    ))
    this.clearTableSelectionState()
  }

  /** 在选中单元格左侧插入列 (第一列左侧也可用) */
  insertTableColumnLeft(): void {
    if (!this._selectedTableId || this._selectedCellRow < 0 || this._selectedCellCol < 0) return
    this.insertTableColumnLeftAt(this._selectedTableId, this._selectedCellRow, this._selectedCellCol)
  }

  /** 在指定单元格左侧插入列 (tableId + 表行下标 + 行内 cell 下标) — 右键菜单/工具栏复用 */
  insertTableColumnLeftAt(tableId: string, row: number, col: number): void {
    const gp = getCellGridPosition(this.pool, tableId, row, col)
    if (!gp) return
    this.commandManager.execute(new TableStructureCommand(
      generateCommandId(), Date.now(), 'user', tableId,
      (pool) => { insertColumnBefore(pool, tableId, gp.col); return true },
    ))
    this.clearTableSelectionState()
  }

  /** 删除选中单元格所在列 */
  deleteTableColumn(): void {
    if (!this._selectedTableId || this._selectedCellRow < 0 || this._selectedCellCol < 0) return
    this.deleteTableColumnAt(this._selectedTableId, this._selectedCellRow, this._selectedCellCol)
  }

  /** 删除指定列 (tableId + 行下标 + 行内 cell 下标 → 网格列) — 右键菜单/工具栏复用 */
  deleteTableColumnAt(tableId: string, row: number, col: number): void {
    const gp = getCellGridPosition(this.pool, tableId, row, col)
    if (!gp) return
    this.commandManager.execute(new TableStructureCommand(
      generateCommandId(), Date.now(), 'user', tableId,
      (pool) => { deleteColumn(pool, tableId, gp.col); return true },
    ))
    this.clearTableSelectionState()
  }

  /** 表格结构变更后的统一收尾: 清选择状态 (重布局/渲染/通知由 Command 事件链完成) */
  private clearTableSelectionState(): void {
    this._selectedTableId = null; this._selectedCellRow = -1; this._selectedCellCol = -1
    this._cellRange = null
    this.draw.cellSelection = null
    /** 表格结构操作/整表删除后, 块级选择、表外光标与行尾光标一并失效 (契约 §31.3.1) */
    this.documentSelected = false
    this.draw.documentSelected = false
    this.blockCaret = null
    this.draw.blockCaret = null
    this.rowEndCaret = null
    this.draw.rowEndCaret = null
  }

  /** 选择性粘贴 (Ctrl+Shift+V) — keep-source / match-destination / plain-text */
  pasteSpecial(format: 'keep-source' | 'match-destination' | 'plain-text'): void {
    const cursor = this.store.state.runtime.cursor
    if (cursor.paragraphPath.length === 0) return

    let data = this.clipboard.paste()
    if (!data || data.nodes.length === 0) {
      this.pasteFromSystem()
      return
    }

    if (format === 'plain-text') {
      data = this.clipboard.pasteAsPlainText()
    } else if (format === 'match-destination') {
      data = this.clipboard.pasteMatchingDestination(this.getTextStyle() || undefined)
    }
    // keep-source: use data as-is

    if (!data || data.nodes.length === 0) return
    const cmd = new InsertNodesCommand(
      generateCommandId(), Date.now(), 'user',
      cursor.paragraphPath, cursor.offset,
      data.nodes,
    )
    this.commandManager.execute(cmd)
  }

  /**
   * 切换编辑器模式 (edit/readonly/form/clean/design/print)
   *
   * mode 的 canonical owner 是 EditorStore.runtime.view.mode (§7.2),
   * React 端经 useEditorStoreSnapshot 订阅回读。此处仅更新 store,
   * 不再 emit 'mode:changed' (已无监听者) 或空 'state:changed'
   * (后者会误触 setDirty(true), 把切模式当成文档变更)。
   */
  setMode(mode: import('./state/EditorRuntimeState').EditorMode): void {
    this.store.setMode(mode)
    // 切出 edit/form (非交互模式) 且有激活控件 → 去激活 (卸载即提交),
    // 防设计态/只读残留 overlay
    if ((mode !== 'edit' && mode !== 'form') && this.getActiveControlId() !== null) {
      this.deactivateControl()
    }
  }

  /**
   * 插入控件库条目 (设计态, 契约 §12.4) — 经 InsertControlCommand。
   * 同时写入语义层 (SmartTextNode.element) 与设计期层 (TemplateDefinition),
   * single 守卫 (§12.1) 在命令 forward 内执行 (重复 single 控件拒绝插入)。
   * 设计期 store 为 per-editor 实例 (§7.6), 惰性建立以支撑空白文档设计态。
   */
  insertControl(element: ElementMeta, definition?: TemplateDefinition): void {
    const cursor = this.store.state.runtime.cursor
    if (cursor.paragraphPath.length === 0) return
    if (!this.templateDefinitions) {
      this.templateDefinitions = new TemplateDefinitionStore()
      // 同步给 Draw, 否则渲染层读到的 store 仍为 null → 控件 controlType 丢失,
      // 带 enums 的 select 会在 Canvas 回退成 radio 选项 (与 overlay 下拉叠加)。
      this.draw.setDocument(this.doc, this.pool, this.presentationStyles, this.templateDefinitions)
    }
    this.commandManager.execute(new InsertControlCommand(
      generateCommandId(), Date.now(), 'user',
      cursor.paragraphPath, cursor.offset,
      element, definition,
    ))
  }

  /** 插入书签 — 在当前光标位置创建 BookmarkNode */
  insertBookmark(name: string): void {
    const cursor = this.store.state.runtime.cursor
    if (cursor.paragraphPath.length === 0) return

    const paraId = cursor.paragraphPath[cursor.paragraphPath.length - 1]
    const offset = cursor.offset
    this.commandManager.execute(new InsertInlineNodeCommand(
      generateCommandId(), Date.now(), 'user',
      cursor.paragraphPath, cursor.offset,
      () => ({
        type: 'bookmark' as const,
        id: generateCommandId(),
        name,
        targetId: paraId,
        targetOffset: offset,
      } as unknown as BaseNode),
    ))
  }

  /**
   * 获取文档中所有书签/标题/脚注目标 (供 BookmarkDialog 使用)。
   *
   * 标题清单经**块级逻辑流** (契约 §31.3 W2) 收集 —— 旧实现扫整个 pool, 与
   * TOCGenerator 的 body-only 扫描是**两份独立实现**, 同一份文档会给出两个不同的
   * "标题清单" (书签对话框看得见节内标题, 侧边栏大纲看不见)。统一到 W2 后二者同源。
   */
  getBookmarkTargets(): { id: string; label: string; type: 'heading' | 'bookmark' | 'footnote'; pageHint?: number }[] {
    const targets: { id: string; label: string; type: 'heading' | 'bookmark' | 'footnote'; pageHint?: number }[] = []
    // pageHint 是 1-based 页号 (对话框显示 p.N); 布局未就绪时为 undefined, 由 UI 自行省略
    const pageOf = (paraId: string): number | undefined => {
      const idx = this.draw.getParagraphPageIndex(paraId)
      return idx === undefined ? undefined : idx + 1
    }
    /** 任意节点 id → 其所属段落的页号 (getParaPageMap 的键只有段落 id) */
    const pageOfNode = (nodeId: string): number | undefined => {
      const para = this.findParagraphContaining(nodeId)
      const paraId = typeof para === 'string' ? para : para?.id
      return paraId ? pageOf(paraId) : undefined
    }
    for (const [, node] of this.pool.nodes) {
      if (node.type === 'bookmark') {
        const bm = node as unknown as { id: string; name: string; targetId?: string }
        // 书签锚在 targetId 上 (可能是文本节点), 故先解析到所属段落再取页
        targets.push({
          id: bm.id, label: bm.name || bm.id, type: 'bookmark',
          pageHint: bm.targetId ? pageOfNode(bm.targetId) : undefined,
        })
      }
    }
    // 标题: 与 TOCGenerator 同源 (W2), 使对话框与侧边栏大纲一致
    for (const blockId of bodyBlockSpine(this.doc, this.pool)) {
      const p = this.pool.nodes.get(blockId) as unknown as
        { id: string; type?: string; outlineLevel?: number; children?: readonly string[] } | undefined
      if (!p || p.type !== 'paragraph') continue
      if (p.outlineLevel && p.outlineLevel > 0) {
        const text = p.children?.map(cid => {
          const cn = this.pool.nodes.get(cid) as { text?: string } | undefined
          return cn?.text || ''
        }).join('') || locale.t('nav.headingFallback', { level: p.outlineLevel })
        targets.push({ id: p.id, label: text, type: 'heading', pageHint: pageOf(p.id) })
      }
    }
    // 脚注: 独立于 body 流 (脚注内容不在 body.children 里)
    for (const [, node] of this.pool.nodes) {
      if (node.type !== 'footnote_content') continue
      const fn = node as unknown as { id: string; children?: readonly string[] }
      // 脚注正文的 children 是段落 id; 取首个段落所在页
      targets.push({
        id: fn.id, label: locale.t('nav.footnoteLabel', { id: fn.id.slice(-4) }), type: 'footnote',
        pageHint: fn.children?.[0] ? pageOf(fn.children[0]) : undefined,
      })
    }
    return targets
  }

  /**
   * 新建批注 (契约 §12.14)。
   *
   * 锚定范围:
   *   - 有选区 → 选区内 `[min(offset), max(offset))`, 允许跨段落, 但必须
   *     同区 (body / 同一页眉页脚变体)。跨区选区仍然拒绝。
   *   - 无选区 → 光标处的**零长度点批注** (不需要先选中文字)。
   *
   * 新建批注**不插入任何节点**: 范围由 CommentThread.rangeStart/rangeEnd
   * 唯一表达。旧实现插入的 comment_marker 既不渲染又占 1 个偏移单位, 会把
   * 同段其它批注的区间整体挤歪。
   *
   * @returns 是否真的创建。无光标、无选区、或跨区选区 → false。
   */
  createComment(content: string): boolean {
    const anchor = this.resolveCommentAnchor()
    if (!anchor) return false

    const threadId = generateCommandId()
    // 线程与首条内容的 id/时间戳都必须在**铸造之前**取定: 工厂在 redo 时会
    // 再跑一次, 工厂内再铸 id / 读钟会让重做后的线程与首次逐字节不同
    // (契约 §8.3 MintedOnce 同一条规则)。
    const entryId = generateCommandId()
    const ts = Date.now()
    const author = this.commentAuthor()
    const rangeStart = { path: [...anchor.startPath], offset: anchor.start }
    const rangeEnd = { path: [...anchor.endPath], offset: anchor.end }

    this.commandManager.execute(new CreateCommentCommand(
      generateCommandId(), Date.now(), author,
      () => ({
        id: threadId,
        rangeStart, rangeEnd,
        author,
        createdAt: ts,
        status: 'open' as const,
        baseVersion: 1,
        anchorStatus: 'valid' as const,
        comments: [{ id: entryId, author, createdAt: ts, content }],
      }),
    ))
    return true
  }

  /** 批注/回复作者 — 与修订共用 currentUser; 未设置时回退 'user' (契约 §12.14) */
  private commentAuthor(): string {
    return this.currentUser?.name ?? 'user'
  }

  /**
   * 批注锚定范围。返回 null = 当前状态无法锚定 (无光标 / 跨区选区)。
   *
   * 跨段落经 `selectionSpine` (W3 读序) 归一, 与选区/复制/删除同一读序;
   * 跨 body↔页眉、跨变体、跨 cell 的选区由 spine 返回 null, 一律拒绝 ——
   * 不做"猜一个段落"的降级。
   */
  private resolveCommentAnchor(): {
    startPath: string[]; start: number; endPath: string[]; end: number
  } | null {
    const sel = this.store.state.runtime.selection

    if (sel.active) {
      const a = sel.anchor
      const f = sel.focus
      const aPara = a.paragraphPath[a.paragraphPath.length - 1]
      const fPara = f.paragraphPath[f.paragraphPath.length - 1]

      if (aPara && fPara && aPara === fPara) {
        const start = Math.min(a.offset, f.offset)
        const end = Math.max(a.offset, f.offset)
        if (start < end) {
          return { startPath: [...a.paragraphPath], start, endPath: [...a.paragraphPath], end }
        }
      } else if (aPara && fPara) {
        const spine = selectionSpine(this.doc, this.pool, aPara, fPara)
        if (!spine) return null
        const ai = spine.spine.indexOf(aPara)
        const fi = spine.spine.indexOf(fPara)
        if (ai < 0 || fi < 0) return null
        if (a.offset !== f.offset || ai !== fi) {
          const forward = ai < fi
          return {
            startPath: [...(forward ? a.paragraphPath : f.paragraphPath)],
            start: forward ? a.offset : f.offset,
            endPath: [...(forward ? f.paragraphPath : a.paragraphPath)],
            end: forward ? f.offset : a.offset,
          }
        }
      }
    }

    const cursor = this.store.state.runtime.cursor
    if (cursor.paragraphPath.length === 0) return null
    // 无选区 → 光标处的**零长度点批注** (契约 §12.14)。DCWriter 式交互:
    // 不必先选中文字, 光标放在哪里就批在哪里; 段首 offset 0 同样合法。
    return {
      startPath: [...cursor.paragraphPath],
      start: cursor.offset,
      endPath: [...cursor.paragraphPath],
      end: cursor.offset,
    }
  }

  /**
   * 批注锚定的文字摘录 —— 面板用它显示"这条批注标的是哪段字"。
   * 跨段落用空格连接各段摘录 (契约 §12.14)。
   */
  getCommentExcerpt(threadId: string): string {
    const thread = (this.doc.comments || []).find((t) => t.id === threadId)
    if (!thread) return ''
    return commentExcerpt(commentSegments(this.doc, this.pool, thread), this.pool)
  }

  /** 获取批注列表 (浅拷贝: 调用方不得改写内部数组) */
  getComments(): CommentThread[] {
    return [...(this.doc.comments || [])]
  }

  /** 批注的分段 client 矩形 (右侧气泡叠加层的几何来源, 契约 §12.14) */
  getCommentClientRects(): Map<string, import('./render/Draw').CommentClientRect[]> {
    return this.draw.getCommentClientRects()
  }

  /** 添加批注回复 (作者同 createComment, 契约 §12.14) */
  addCommentReply(threadId: string, content: string): void {
    this.commandManager.execute(new AddCommentReplyCommand(
      generateCommandId(), Date.now(), this.commentAuthor(), threadId, generateCommandId(), content,
    ))
  }

  /** 删除一条批注回复 (可撤销, 契约 §12.14) */
  deleteCommentReply(threadId: string, replyId: string): boolean {
    const thread = (this.doc.comments || []).find(t => t.id === threadId)
    if (!thread || !thread.comments.some(c => c.id === replyId)) return false
    this.commandManager.execute(new DeleteCommentReplyCommand(
      generateCommandId(), Date.now(), this.commentAuthor(), threadId, replyId,
    ))
    return true
  }

  /** 删除整条批注线程 (可撤销; 同时清理旧文档遗留的 marker, 契约 §12.14) */
  deleteComment(threadId: string): boolean {
    if (!(this.doc.comments || []).some(t => t.id === threadId)) return false
    this.commandManager.execute(new DeleteCommentCommand(
      generateCommandId(), Date.now(), this.commentAuthor(), threadId,
    ))
    if (this.activeCommentThreadId === threadId) this.setActiveCommentThread(null)
    return true
  }

  /** 解决/重新打开批注 */
  resolveComment(threadId: string, resolved: boolean): void {
    this.commandManager.execute(new ResolveCommentCommand(
      generateCommandId(), Date.now(), this.commentAuthor(), threadId, resolved,
    ))
  }

  /**
   * 命中光标所在的批注线程 (文档 → 面板反选, 契约 §12.14)。
   * 与渲染共用 commentSegments, 不允许第二套区间算法。
   */
  getCommentThreadAt(paragraphPath: readonly string[], offset: number): string | null {
    const paraId = paragraphPath[paragraphPath.length - 1]
    if (!paraId) return null
    for (const thread of this.doc.comments || []) {
      if (commentContains(commentSegments(this.doc, this.pool, thread), paraId, offset)) {
        return thread.id
      }
    }
    return null
  }

  /** 当前选中的批注线程 (运行时视图态, 不序列化) */
  setActiveCommentThread(threadId: string | null): void {
    const exists = threadId !== null && (this.doc.comments || []).some(t => t.id === threadId)
    const next = exists ? threadId : null
    if (this.activeCommentThreadId === next) return
    this.activeCommentThreadId = next
    this.draw.setActiveCommentThread(next)
    this.draw.render(this.pool, this.store.state.runtime)
  }

  getActiveCommentThread(): string | null { return this.activeCommentThreadId }

  /**
   * 批注强调层开关 (契约 §12.14) — 纯视图开关, 不改文档/布局/序列化。
   * 关闭后锚定文字仍保留淡底色, 只是去掉正常高亮与锚点标记。
   */
  setShowCommentMarks(on: boolean): void {
    if (this.draw.showCommentMarks === on) return
    this.draw.showCommentMarks = on
    this.store.setShowCommentMarks(on)
    this.draw.render(this.pool, this.store.state.runtime)
  }
  getShowCommentMarks(): boolean { return this.draw.showCommentMarks }

  /**
   * 重排的**唯一前置**: 先把键索引与公式图对齐, 再重排 (契约 §12.12.6)。
   *
   * 两个布局入口都经它 —— `commitDocumentChange` (document:changed 流水线, 不跑
   * 插件钩子) 与 `relayout` (换文档 / undo / redo, 环绕插件钩子)。漏掉任何一条,
   * 那条路径上的公式就按上一次的键索引算: 换文档后指向别人的节点、撤销一次元素
   * 改名后指向已经改掉的旧键 —— 两种都不报错, 只是算错。
   *
   * 判据本身只花几次整数/引用比较 (见 ensureComputedValuesSynced), 所以它落在
   * 每次击键的路径上也无所谓。
   */
  private recomputeLayout(invalidation?: import('./command/ICommand').InvalidationScope): void {
    this.ensureComputedValuesSynced()
    this.draw.recomputeLayout(this.pool, invalidation)
  }

  /**
   * 重排重绘 —— 插件 layout 钩子在此环绕 (before → 布局 → after)。
   * 三处调用点统一走这里, 使钩子不会因某个路径忘了调用而漏触发。
   */
  private relayout(): void {
    const hook = this.pluginManager.getHook()
    hook.emitBeforeLayout(this.pool)
    this.recomputeLayout()
    hook.emitAfterLayout(this.pool)
  }

  execCommand(command: ICommand): void { this.commandManager.execute(command) }
  undo(): void { this.commandManager.undo() }
  redo(): void { this.commandManager.redo() }
  canUndo(): boolean { return this.commandManager.canUndo() }

  /** 应用页面设置 — 更新 DocumentTree.pageSetup + 分页渲染间隙, 然后重排重绘 */
  applyPageSetup(values: {
    marginTop: number; marginBottom: number; marginLeft: number; marginRight: number
    pageWidth: number; pageHeight: number; orientation: 'portrait' | 'landscape'
    pageVerticalGap?: number
  }): void {
    this.commandManager.execute(new SetPageSetupCommand(
      generateCommandId(), Date.now(), 'user',
      {
        width: values.pageWidth,
        height: values.pageHeight,
        marginTop: values.marginTop,
        marginBottom: values.marginBottom,
        marginLeft: values.marginLeft,
        marginRight: values.marginRight,
        orientation: values.orientation,
      },
    ))
    // 分页渲染间隙 — 存储不修改, 仅影响渲染视口
    if (typeof values.pageVerticalGap === 'number') {
      this.draw.setPageVerticalGap(values.pageVerticalGap)
    }
  }
  canRedo(): boolean { return this.commandManager.canRedo() }

  /** 复制: 选区范围 → 深度克隆 → 内存剪贴板 + 系统剪贴板 */
  copy(): void {
    console.debug('[Editor] copy() called')
    const runtime = this.store.state.runtime
    const sel = runtime.selection
    const cursor = runtime.cursor

    if (sel.active) {
      this.clipboard.copy(
        sel.anchor.paragraphPath, sel.anchor.offset,
        sel.focus.paragraphPath, sel.focus.offset,
        this.doc, this.pool,
      )
    } else if (cursor.paragraphPath.length > 0) {
      // 无选区: 复制光标所在整段
      const para = this.pool.nodes.get(cursor.paragraphPath[cursor.paragraphPath.length - 1])
      if (para) {
        const len = this.getParagraphTextLength(para as unknown as Paragraph)
        this.clipboard.copy(
          cursor.paragraphPath, 0,
          cursor.paragraphPath, len,
          this.doc, this.pool,
        )
      }
    }
  }

  /**
   * 复制图片节点 (P2 图片复制) — 纯副作用, 不入命令/undo 栈。
   *
   * 由右键菜单 image 命中「复制」分派; 直接按 nodeId 取节点并委托
   * ClipboardManager.copyImage 包装为合成段落存入内存剪贴板, 粘贴复用
   * InsertNodesCommand 管线。返回 false 表示 nodeId 非图片节点或不存在。
   */
  copyImage(nodeId: string): boolean {
    const node = this.pool.nodes.get(nodeId) as unknown as ImageNode | undefined
    if (!node || node.type !== 'image') return false
    this.clipboard.copyImage(node)
    return true
  }

  /** 删除当前选区内容 (跨段落逐段删除 + 合并), 用于粘贴前替换选区 */
  /**
   * 剪切: 复制选区到剪贴板 + 原子删除 (契约 RULE 11)。
   *
   * 复制是副作用 (不入命令栈, 不被 undo/redo); 删除经 deleteSelection()
   * 将 deleteSelectedRange 可能发出的多条 DeleteRange/Merge 命令合并为
   * 单个 undo 单元, 使跨段落剪切也只需一次 undo。
   */
  cut(): void {
    const selection = this.store.state.runtime.selection
    if (!selection.active) return
    this.copy()
    this.deleteSelection()
  }

  /**
   * 原子删除选区 (契约 RULE 11) — 跨段落选区亦打包为单个 undo 单元。
   *
   * deleteSelectedRange 为跨段落选区逐段发出 DeleteRange + MergeParagraph 命令,
   * 未经事务包装时每条命令各占一个 undo 单元, 一次 Ctrl+Z 只能还原其中一条。
   * 此处用 beginMacro/endMacro 将整次删除合并为单个 undo 单元 (与 cut 一致),
   * 使右键「删除」跨段落选区也只需一次 undo。
   */
  deleteSelection(): boolean {
    this.commandManager.beginMacro()
    const result = this.deleteSelectedRange()
    this.commandManager.endMacro()
    return result
  }

  /**
   * 删除选区内容 — v21.0 Phase 4: 区分 body/cell 作用域
   *
   * 同 cell 内选区: 在 cell.children 上操作
   * body 内选区: 在 doc.body.children 上操作 (原有逻辑)
   * 跨域选区: 不允许, 直接返回 false
   */
  deleteSelectedRange(): boolean {
    const selection = this.store.state.runtime.selection
    if (!selection.active) return false

    const aId = selection.anchor.paragraphPath[selection.anchor.paragraphPath.length - 1]
    const fId = selection.focus.paragraphPath[selection.focus.paragraphPath.length - 1]
    const aOff = selection.anchor.offset
    const fOff = selection.focus.offset

    // 同段落选区 — 不需要查找 siblings, 直接删除偏移范围
    if (aId === fId) {
      const start = Math.min(aOff, fOff)
      const end = Math.max(aOff, fOff)
      if (end > start) {
        this.commandManager.execute(new DeleteRangeCommand(generateCommandId(), Date.now(), 'user', selection.anchor.paragraphPath, start, end))
      }
      this.store.setCursor({ paragraphPath: selection.anchor.paragraphPath, offset: start, visible: true })
      return true
    }

    // 跨段选区: 段落读序与复制/高亮同源 (契约 §31.3 W3-SELECTION)。
    // body↔cell / 跨 cell 都是线性文本范围 —— 用户看到复制到的高亮，删除就删它;
    // 块结构 (表格、块级图) 不在范围里，删除只作用于它能寻址到的段落。
    const spineInfo = selectionSpine(this.doc, this.pool, aId, fId)
    if (!spineInfo) return false
    const segments = collectSelectionSegments(spineInfo.spine, aId, aOff, fId, fOff)
    if (segments.length === 0) return false

    // 从后往前删, 避免索引漂移
    for (let si = segments.length - 1; si >= 0; si--) {
      const seg = segments[si]
      const totalLen = this.getParagraphTextLengthById(seg.paraId)
      const start = Math.min(seg.start, totalLen)
      const end = Math.min(seg.end, totalLen)
      if (end <= start) continue
      const path = [...selection.anchor.paragraphPath.slice(0, -1), seg.paraId]
      this.commandManager.execute(new DeleteRangeCommand(generateCommandId(), Date.now(), 'user', path, start, end))
    }

    // 跨段落选区: 逐段并入其**同容器且相邻**的前一段落。MergeParagraph 自己判
    // 前驱 (无前驱 / 前驱不是段落 / 跨容器) 并返回 null，不入撤销栈 —— 所以这里
    // 不必维护索引，块边界 (表格) 天然不会被跨过。
    const isParagraphNode = (id: string): boolean =>
      (this.pool.nodes.get(id) as { type?: string } | undefined)?.type === 'paragraph'
    for (let si = 1; si < segments.length; si++) {
      const seg = segments[si]
      if (!isParagraphNode(seg.paraId)) continue
      const mergePath = [...selection.anchor.paragraphPath.slice(0, -1), seg.paraId]
      this.commandManager.execute(new MergeParagraphCommand(generateCommandId(), Date.now(), 'user', mergePath))
    }

    // 光标落到删除起点 (首个片段的选区起点)
    const loSeg = segments[0]
    const loParaId = loSeg.paraId
    const loOff = Math.min(loSeg.start, this.getParagraphTextLengthById(loParaId))
    this.store.setCursor({ paragraphPath: [...selection.anchor.paragraphPath.slice(0, -1), loParaId], offset: loOff, visible: true })

    return true
  }

  /** 粘贴: 先删选区再插入 (支持 undo/redo) */
  paste(): void {
    // 有选区时先删除选中内容
    this.deleteSelectedRange()

    const cursor = this.store.state.runtime.cursor
    if (cursor.paragraphPath.length === 0) return

    const data = this.clipboard.paste()
    if (!data || data.nodes.length === 0) {
      // 内存剪贴板为空 → 尝试从系统剪贴板读取纯文本兜底
      this.pasteFromSystem()
      return
    }

    const cmd = new InsertNodesCommand(
      generateCommandId(), Date.now(), 'user',
      cursor.paragraphPath, cursor.offset,
      data.nodes,
    )
    this.commandManager.execute(cmd)
  }

  /** 从系统剪贴板读取纯文本 → 构造 ClipboardData → InsertNodesCommand */
  private async pasteFromSystem(): Promise<void> {
    try {
      const clipboard = this.host.platform.clipboard
      if (!clipboard.canRead()) return
      const text = await clipboard.readText()
      if (text) {
        this.clipboard.setPlainText(text)
        const data = this.clipboard.paste()
        if (data && data.nodes.length > 0 && this.store.state.runtime.cursor.paragraphPath.length > 0) {
          const cursor = this.store.state.runtime.cursor
          const cmd = new InsertNodesCommand(
            generateCommandId(), Date.now(), 'user',
            cursor.paragraphPath, cursor.offset,
            data.nodes,
          )
          this.commandManager.execute(cmd)
        }
      }
    } catch { /* 权限拒绝或非 HTTPS, 忽略 */ }
  }

  /**
   * 同步系统剪贴板 → 内存剪贴板 (焦点/可见性变化时调用)。
   *
   * 场景: 用户在编辑器内复制后, 又到外部应用复制了新内容, 回到编辑器粘贴。
   * 此时系统剪贴板已被外部改写, 但内存剪贴板仍是旧数据。通过对比两者的
   * 纯文本, 若不一致则用系统剪贴板内容覆盖内存, 使粘贴得到最新外部内容。
   */
  private syncExternalClipboard(): void {
    try {
      const clipboard = this.host.platform.clipboard
      if (!clipboard.canRead()) return
      // 图片数据无纯文本表示, 系统剪贴板(纯文本)不可能带来更「新」的图片内容,
      // 用系统文本覆盖会丢失已复制的图片 → 跳过同步。
      if (this.clipboard.isImageData()) return
      clipboard.readText().then((text) => {
        if (text && text !== this.clipboard.getPlainText()) {
          this.clipboard.setPlainText(text)
          console.debug('[Clipboard] external clipboard synced from system')
        }
      }).catch(() => { /* 权限拒绝或非安全上下文, 忽略 */ })
    } catch { /* 忽略 */ }
  }

  /** 切换文本样式 (bold/italic/underline) → FormatTextRangeCommand, 支持段内局部选区 */
  toggleFormat(style: Partial<import('./document/core/DocumentModel').TextStyle>): void {
    const selection = this.store.state.runtime.selection
    const cursor = this.store.state.runtime.cursor

    const ranges = this.resolveTargetFormatRanges(selection, cursor)
    if (!ranges || ranges.length === 0) return

    // Toggle: 读选区首个文本节点已有样式决定方向 (有→false/无→true)
    const firstNode = this.getFirstRangeTextNodeStyle(ranges[0])
    const changes: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(style)) {
      if (val === true && firstNode?.[key as keyof typeof firstNode]) {
        changes[key] = false
      } else {
        changes[key] = val
      }
    }

    const cmd = new FormatTextRangeCommand(
      generateCommandId(), Date.now(), 'user',
      ranges,
      changes as Partial<import('./document/core/DocumentModel').TextStyle>,
      'merge',
    )
    this.commandManager.execute(cmd)
  }

  /** 清除光标/选区处所有文本格式 (TASK-473) */
  clearFormat(): void {
    const selection = this.store.state.runtime.selection
    const cursor = this.store.state.runtime.cursor

    const ranges = this.resolveTargetFormatRanges(selection, cursor)
    if (!ranges || ranges.length === 0) return

    // 全量替换为默认样式 (replace 模式, 未指定字段重置为默认)
    const cmd = new FormatTextRangeCommand(generateCommandId(), Date.now(), 'user', ranges, {}, 'replace')
    this.commandManager.execute(cmd)
  }

  /** 格式刷: 激活/取消 — 委托 FormatPainter, 状态同步到 EditorStore (canonical owner, §7.2) */
  setFormatPainterActive(active: boolean): void {
    this.formatPainter.setActive(active)
  }

  /** 格式刷是否激活 */
  get isFormatPainterActive(): boolean { return this.formatPainter.isActive }

  /** 设置光标/选区段落的格式 (对齐/缩进/列表) — v20.35 支持跨段落选区 */
  setParagraphStyle(style: Partial<import('./document/core/DocumentModel').ParagraphStyle>): void {
    const paraIds = this.getSelectedParagraphIds()
    if (paraIds.length === 0) return
    const ts = Date.now()
    for (const paraId of paraIds) {
      const cmd = new ParagraphStyleCommand(
        generateCommandId(), ts, 'user',
        [paraId], style,
      )
      this.commandManager.execute(cmd)
    }
  }

  /** 调整选中段落的缩进 (逐段独立计算, 支持跨段落选区) */
  adjustIndent(delta: number): void {
    const paraIds = this.getSelectedParagraphIds()
    if (paraIds.length === 0) return
    const ts = Date.now()
    for (const paraId of paraIds) {
      const para = this.pool.nodes.get(paraId) as { indent?: number } | undefined
      const cur = para?.indent ?? 0
      const newIndent = Math.max(0, cur + delta)
      const cmd = new ParagraphStyleCommand(
        generateCommandId(), ts, 'user',
        [paraId], { indent: newIndent },
      )
      this.commandManager.execute(cmd)
    }
  }

  /**
   * 调整列表嵌套层级
   * - 列表段落: delta>0 增加 level (Tab), delta<0 减少 level (Shift+Tab)
   * - level<1 时移除列表 (取消列表)
   * - 非列表段落: 回退到 adjustIndent 行为
   */
  adjustListLevel(delta: number): void {
    const paraIds = this.getSelectedParagraphIds()
    if (paraIds.length === 0) return
    const ts = Date.now()
    for (const paraId of paraIds) {
      const para = this.pool.nodes.get(paraId) as {
        list?: { type: 'bullet' | 'ordered'; level?: number; numberStyle?: string }
        indent?: number
      } | undefined
      if (para?.list) {
        if (delta > 0) {
          // Tab: 增加嵌套层级
          const newLevel = (para.list.level || 1) + delta
          const cmd = new ParagraphStyleCommand(
            generateCommandId(), ts, 'user',
            [paraId], { list: { ...para.list, level: newLevel } as import('./document/core/DocumentModel').ListStyle, indent: 0 },
          )
          this.commandManager.execute(cmd)
        } else {
          // Shift+Tab: 减少嵌套层级
          const currentLevel = para.list.level || 1
          const newLevel = currentLevel + delta // delta 为负值
          if (newLevel < 1) {
            // 取消列表: 移除 list 属性
            const cmd = new ParagraphStyleCommand(
              generateCommandId(), ts, 'user',
              [paraId], { list: undefined, indent: 0 },
            )
            this.commandManager.execute(cmd)
          } else {
            const cmd = new ParagraphStyleCommand(
              generateCommandId(), ts, 'user',
              [paraId], { list: { ...para.list, level: newLevel } as import('./document/core/DocumentModel').ListStyle, indent: 0 },
            )
            this.commandManager.execute(cmd)
          }
        }
      } else {
        // 非列表段落: 保持原有的像素缩进行为
        const cur = para?.indent ?? 0
        const newIndent = Math.max(0, cur + delta * 24)
        const cmd = new ParagraphStyleCommand(
          generateCommandId(), ts, 'user',
          [paraId], { indent: newIndent },
        )
        this.commandManager.execute(cmd)
      }
    }
  }

  /** 文本节点有效样式 (含标题强制加粗 + 缩放字号), 供选区快照与光标处样式复用 */
  private effectiveTextStyleForNode(textNodeId: string): import('./document/core/DocumentModel').TextStyle | null {
    const node = this.pool.nodes.get(textNodeId)
    if (!node || node.type !== 'text') return null
    const tn = node as unknown as import('./document/core/DocumentModel').TextNode
    // 标题: LayoutEngine 渲染时强制 bold=true + 缩放字号, 工具栏必须同步反映
    const para = this.findParagraphContaining(textNodeId)
    const outlineLevel = (para as unknown as { outlineLevel?: number } | null)?.outlineLevel ?? 0
    const isHeading = outlineLevel > 0
    const HEADING_SCALE: Record<number, number> = { 1: 2.0, 2: 1.5, 3: 1.25, 4: 1.125, 5: 1.0, 6: 0.875 }
    const headingScale = isHeading ? (HEADING_SCALE[outlineLevel] ?? 1) : 1
    const baseSize = tn.size || 16
    return {
      font: tn.font,
      size: isHeading ? Math.round(baseSize * headingScale) : tn.size,
      bold: isHeading ? true : tn.bold,
      italic: tn.italic,
      underline: tn.underline,
      underlineStyle: tn.underlineStyle,
      strikeout: tn.strikeout,
      superscript: tn.superscript,
      subscript: tn.subscript,
      color: tn.color,
      highlight: tn.highlight,
      letterSpacing: tn.letterSpacing,
    }
  }

  /** 获取光标/选区文本样式快照 (供 Toolbar 状态同步) */
  getTextStyle(): {
    font?: string; size?: number
    bold?: boolean; italic?: boolean; underline?: boolean
    underlineStyle?: 'single' | 'double' | 'wave'
    strikeout?: boolean; superscript?: boolean; subscript?: boolean
    color?: string; highlight?: string; letterSpacing?: number
  } | null {
    // 有选区 → 选区样式快照 (统一→值, 混合→undefined 不定态)
    const selection = this.store.state.runtime.selection
    if (selection.active) {
      const nodeIds = this.collectSelectionTextNodeIds(selection)
      if (nodeIds.length > 0) {
        const styles: import('./document/core/DocumentModel').TextStyle[] = []
        for (const nid of nodeIds) {
          const s = this.effectiveTextStyleForNode(nid)
          if (s) styles.push(s)
        }
        return styles.length > 0 ? uniformTextStyle(styles) : null
      }
    }

    // 无选区 → 取光标紧邻后方字符格式
    const cursor = this.store.state.runtime.cursor
    if (cursor.paragraphPath.length === 0) return null
    const paraId = cursor.paragraphPath[cursor.paragraphPath.length - 1]
    const def = this.effectiveParagraphDefault(paraId)
    const resolved = this.pool.resolveCharOffset(paraId, cursor.offset)
    if (resolved) {
      const s = this.effectiveTextStyleForNode(resolved.textNodeId)
      return s ? { ...s, font: s.font || def.font, size: s.size || def.size } : null
    }
    // 光标在段尾 → 取最后一个 text node 的样式 (继承上一字符格式)
    const paraChildren = this.pool.nodes.get(paraId) as { children?: readonly string[] } | undefined
    if (paraChildren?.children) {
      for (let i = paraChildren.children.length - 1; i >= 0; i--) {
        const n = this.pool.nodes.get(paraChildren.children[i]) as { type?: string } | undefined
        if (n?.type === 'text') {
          const s = this.effectiveTextStyleForNode(paraChildren.children[i])
          return s ? { ...s, font: s.font || def.font, size: s.size || def.size } : null
        }
      }
    }
    return null
  }

  /**
   * 段落实际默认字体/字号 — 取首个文本 run 的 font/size, 缺省 16。
   * 供工具栏样式投影在节点未显式设字号时读出「实际渲染字号」(而非硬编码兜底),
   * 与 LayoutEngine.paraRunDefault 同源语义。
   */
  private effectiveParagraphDefault(paraId: string): { font: string; size: number } {
    const para = this.pool.nodes.get(paraId) as { children?: readonly string[] } | undefined
    if (para?.children) {
      for (const cid of para.children) {
        const n = this.pool.nodes.get(cid) as { type?: string; font?: string; size?: number } | undefined
        if (n?.type === 'text') return { font: n.font || 'SimSun', size: n.size || 16 }
      }
    }
    return { font: 'SimSun', size: 16 }
  }

  /** 单段落格式投影 (alignment 缺省视为 left) */
  private paragraphStyleProjectionOf(paraId: string): { alignment?: string; listType?: string; listLevel?: number; numberStyle?: string; continueNumbering?: boolean; indent?: number; outlineLevel?: number; lineHeight?: number; firstLineIndent?: number } {
    const para = this.pool.nodes.get(paraId) as Record<string, unknown> | undefined
    const list = para?.list as { type?: string; level?: number; numberStyle?: string; continueNumbering?: boolean } | undefined
    return {
      alignment: (para?.alignment as string | undefined) ?? 'left',
      listType: list?.type,
      listLevel: list?.level,
      numberStyle: list?.numberStyle,
      continueNumbering: list?.continueNumbering,
      indent: para?.indent as number | undefined,
      outlineLevel: para?.outlineLevel as number | undefined,
      lineHeight: para?.lineHeight as number | undefined,
      firstLineIndent: para?.firstLineIndent as number | undefined,
    }
  }

  /** 获取光标/选区段落格式 (供 Toolbar active 状态) — 多段落统一→值, 混合→undefined */
  getParagraphStyle(): { alignment?: string; listType?: string; listLevel?: number; numberStyle?: string; continueNumbering?: boolean; indent?: number; outlineLevel?: number; lineHeight?: number; firstLineIndent?: number } | null {
    const paraIds = this.getSelectedParagraphIds()
    if (paraIds.length === 0) return null

    const projections = paraIds.map(id => this.paragraphStyleProjectionOf(id))
    const KEYS = ['alignment', 'listType', 'listLevel', 'numberStyle', 'continueNumbering', 'indent', 'outlineLevel', 'lineHeight', 'firstLineIndent'] as const
    const merged: { alignment?: string; listType?: string; listLevel?: number; numberStyle?: string; continueNumbering?: boolean; indent?: number; outlineLevel?: number; lineHeight?: number; firstLineIndent?: number } = {}
    const first = projections[0]
    for (const k of KEYS) (merged as Record<string, unknown>)[k] = (first as Record<string, unknown>)[k]
    for (let i = 1; i < projections.length; i++) {
      const p = projections[i]
      for (const k of KEYS) {
        if ((merged as Record<string, unknown>)[k] !== (p as Record<string, unknown>)[k]) {
          (merged as Record<string, unknown>)[k] = undefined
        }
      }
    }
    return merged
  }

  /** 收集当前选区涉及的所有段落 ID */
  private getSelectedParagraphIds(): string[] {
    const selection = this.store.state.runtime.selection
    const cursor = this.store.state.runtime.cursor

    if (selection.active) {
      const anchorParaId = selection.anchor.paragraphPath[selection.anchor.paragraphPath.length - 1]
      const focusParaId = selection.focus.paragraphPath[selection.focus.paragraphPath.length - 1]
      if (anchorParaId && focusParaId && anchorParaId !== focusParaId) {
        const sp = selectionSpine(this.doc, this.pool, anchorParaId, focusParaId)
        if (sp) {
          const aIdx = sp.spine.indexOf(anchorParaId)
          const fIdx = sp.spine.indexOf(focusParaId)
          if (aIdx >= 0 && fIdx >= 0) {
            const lo = Math.min(aIdx, fIdx)
            const hi = Math.max(aIdx, fIdx)
            const ids: string[] = []
            for (let i = lo; i <= hi; i++) ids.push(sp.spine[i])
            return ids
          }
        }
      }
    }

    // 单段落: 光标所在段落
    if (cursor.paragraphPath.length === 0) return []
    return [cursor.paragraphPath[cursor.paragraphPath.length - 1]]
  }

  /**
   * 全选 (契约 §31.3.1):
   *   - 页眉/页脚编辑态 → 只选该区域文本 (保持旧行为);
   *   - 光标在表格内 → 第一次选整表, 第二次选全文;
   *   - 其余 → 选全文, 并置 documentSelected (Delete/Backspace 会连同表格等块一起删)。
   */
  selectAll(): void {
    const hf = this.store.state.headerFooterEdit
    if (hf.active && (hf.section === 'header' || hf.section === 'footer')) {
      const spine = [...hfParagraphsForPage(this.doc, hf.section, hf.pageIndex + 1)]
      if (spine.length === 0) return
      this.documentSelected = false
      this.draw.documentSelected = false
      this.blockCaret = null
      this.draw.blockCaret = null
      const firstParaId = spine[0]
      const lastParaId = spine[spine.length - 1]
      const totalLen = this.getParagraphTextLengthById(lastParaId)
      this.store.setSelection({
        anchor: { paragraphPath: [this.doc.id, firstParaId], offset: 0, visible: false },
        focus: { paragraphPath: [this.doc.id, lastParaId], offset: totalLen, visible: false },
        active: true,
        granularity: 'character',
      })
      this.draw.render(this.pool, this.store.state.runtime)
      return
    }

    // Ctrl+A 在表格内: 第一次选整表 (再按一次才选全文)
    const cursor = this.store.state.runtime.cursor
    const scope = cursor.paragraphPath.length > 0
      ? getCaretScope(cursor.paragraphPath, this.pool)
      : null
    if (scope?.type === 'cell') {
      const tableId = scope.tableId
      if (this.getWholeTableSelection() !== tableId && this.selectWholeTable(tableId)) return
    }

    const spine = bodyParagraphSpine(this.doc, this.pool)
    if (spine.length === 0) return
    const firstParaId = spine[0]
    const lastParaId = spine[spine.length - 1]
    const totalLen = this.getParagraphTextLengthById(lastParaId)
    // 整表选择让位给全文选择; clear 会重置 documentSelected, 故先清后置
    this.clearTableSelectionState()
    this.documentSelected = true
    this.draw.documentSelected = true
    this.store.setSelection({
      anchor: { paragraphPath: [this.doc.id, firstParaId], offset: 0, visible: false },
      focus: { paragraphPath: [this.doc.id, lastParaId], offset: totalLen, visible: false },
      active: true,
      granularity: 'character',
    })
    this.draw.render(this.pool, this.store.state.runtime)
  }

  getEventBus(): EventBus { return this.eventBus }
  getDraw(): Draw { return this.draw }
  getPool(): NodePool { return this.pool }
  getInputComposer(): InputComposer { return this.inputComposer }
  getKeyboardHandler(): KeyboardHandler { return this.keyboardHandler }
  getStore(): EditorStore { return this.store }

  setRuntimeState(state: EditorRuntimeState): void { this.draw.setRuntimeState(state) }
  setScale(scale: number): void {
    this.draw.setScale(scale)
    this.store.setScale(scale)
  }
  /** 页眉页脚编辑模式切换 — 同步 EditorStore (canonical owner, §7.2) 与 Draw (渲染镜像) */
  setHeaderFooterEditActive(active: boolean, section?: 'header' | 'footer', pageIndex?: number): void {
    const page = pageIndex ?? (active ? this.draw.getActivePageIndex() : undefined)
    this.draw.setHeaderFooterEditActive(active, section, page)
    this.store.setHeaderFooterEdit(active, section, page)
  }
  /** 页眉页脚编辑模式是否激活 */
  isHeaderFooterEditActive(): boolean { return this.store.state.headerFooterEdit.active }
  /** 当前编辑的页眉/页脚区域 */
  getHeaderFooterEditSection(): 'header' | 'footer' { return this.store.state.headerFooterEdit.section }
  /**
   * 页眉页脚「编辑目标页」下标 (0-based, 契约 §7.2/§7.9)。
   * 页眉页脚段落每页都有副本, 定页才能让光标/控件 overlay 落在正在看的那页。
   */
  getHeaderFooterEditPageIndex(): number { return this.store.state.headerFooterEdit.pageIndex }
  /** 重钉编辑目标页 — 点击命中某页页眉/页脚带时由 MouseHandler 调用 (唯一写入方之一) */
  setHeaderFooterEditPage(pageIndex: number): void {
    this.draw.setHeaderFooterEditPage(pageIndex)
    this.store.setHeaderFooterEdit(this.store.state.headerFooterEdit.active, undefined, pageIndex)
  }
  /** 页眉页脚选项 (canonical owner = DocumentTree) */
  getHeaderFooterConfig(): HeaderFooterConfig {
    return this.doc.headerFooterConfig ?? { ...DEFAULT_HEADER_FOOTER_CONFIG }
  }
  /** 变更页眉页脚选项 — 走 Command 系统 (支持 undo/redo) 并同步 EditorStore 投影 */
  setHeaderFooterConfig(patch: Partial<HeaderFooterConfig>): void {
    this.commandManager.execute(new SetHeaderFooterConfigCommand(generateCommandId(), Date.now(), 'user', patch))
    this.store.setHeaderFooterConfig(this.getHeaderFooterConfig())
  }
  /**
   * 获取字数统计 (R36)。
   *
   * 口径: **段落逻辑流** (契约 §31.3 W3) 上的段落文本 —— 含 Section 内段落与
   * 表格 cell 内段落。旧实现只遍历 body 直接子节点, 页眉/正文里的表格与 Section
   * 内容都漏计 (既有缺口 X9, P2 一并收敛)。
   *
   * 页眉/页脚不计入 (它们是页带内容, 会随页重复; 计进去会让字数随页数上涨)。
   */
  getWordCount(): { chars: number; words: number; paragraphs: number; selectedChars?: number; selectedWords?: number } {
    let chars = 0
    let words = 0
    let paragraphs = 0

    for (const paraId of bodyParagraphSpine(this.doc, this.pool)) {
      const para = this.pool.nodes.get(paraId) as { type?: string; children?: readonly string[] } | undefined
      if (!para?.children || para.type !== 'paragraph') continue
      paragraphs++
      for (const cid of para.children) {
        const cn = this.pool.nodes.get(cid) as { type?: string; text?: string } | undefined
        if (cn?.type === 'text' && cn.text) {
          const t = cn.text
          chars += [...t].length  // 字符数 (含CJK)
          // 英文单词数: 按空白/标点分割
          words += (t.match(/[\w一-鿿]+/g) || []).length
        }
      }
    }

    // 选区统计
    let selectedChars: number | undefined
    let selectedWords: number | undefined
    const sel = this.store.state.runtime.selection
    if (sel.active) {
      // 复用 collectSelectionTextNodeIds: 同段/跨段选区统一收集 (修复跨段选区计数缺失)
      const nodeIds = this.collectSelectionTextNodeIds(sel)
      let selText = ''
      for (const nid of nodeIds) {
        const n = this.pool.nodes.get(nid) as { text?: string } | undefined
        if (n?.text) selText += n.text
      }
      selectedChars = [...selText].length
      selectedWords = (selText.match(/[\w一-鿿]+/g) || []).length
    }

    return { chars, words, paragraphs, selectedChars, selectedWords }
  }

  /**
   * 设置/清除数字水印 (R35, 契约 §12.4) —— 先应用渲染器, 再经 command 落盘
   * `doc.pageSetup.watermark`。
   *
   * 传 null = 移除水印 (写 `watermark: undefined`; SetPageSetupCommand 走
   * Object.assign, 键置 undefined 后 JSON 往返即"无水印")。没有这条路径的话
   * 用户能设不能删 —— 水印是文档内容, 单向可写等于半接通。
   */
  setWatermark(config: WatermarkConfig | null): void {
    // 先更新渲染器水印状态, 使随后 command 触发的同步 document:changed render 显示新状态
    this.draw.setWatermark(config)
    // 再经 SetPageSetupCommand 持久化 (undoable + dirty + serialize/load 往返)
    this.commandManager.execute(new SetPageSetupCommand(
      generateCommandId(), Date.now(), 'user',
      { watermark: config ?? undefined },
    ))
  }

  /** 读取当前水印 (无则 undefined) —— 供设置对话框以现值为初值, 而非每次从默认值起 */
  getWatermark(): WatermarkConfig | undefined {
    return this.doc.pageSetup?.watermark
  }

  /**
   * 运行医学文书质控 (契约 §12.2 特征隔离)。
   *
   * 只读派生: 读 doc + pool, 不写文档、不产生命令、不进 undo 栈 —— 与
   * Editor.computeControlScore 同性质 (§12.6.2 layer E 同旨)。谁来跑、跑多频
   * (防抖/提交前) 是调用方的策略, 引擎只提供一次纯查询。
   *
   * 注: QCResult.score 是**合规分** (100 减扣分), 与 ControlScorer 的量表分
   * 是两套口径, 不得合并 (§7.5 / §12.6.2 layer E)。
   */
  runQC(): QCResult {
    return this.qcEngine.check(this.doc, this.pool)
  }

  /**
   * 光标处客户区矩形 —— 供 UI 滚动定位 (质控问题跳转 / 批注跳转)。
   * 无光标或光标所在段落未布局 → null。
   */
  getCaretClientRect(): { left: number; top: number; width: number; height: number } | null {
    return this.draw.getCaretClientRect(this.pool, this.store.state.runtime)
  }

  /** 自动更正: IME 输入后检测光标前文本是否需要替换 (R43) */  private applyAutoCorrect(paragraphPath: string[]): void {
    const paraId = paragraphPath[paragraphPath.length - 1]
    if (!paraId) return

    // 获取段落完整文本
    const para = this.pool.nodes.get(paraId) as { children?: readonly string[] } | undefined
    if (!para?.children) return
    let fullText = ''
    for (const cid of para.children) {
      const n = this.pool.nodes.get(cid) as { type?: string; text?: string } | undefined
      if (n?.type === 'text') fullText += n.text || ''
    }

    const cursor = this.store.state.runtime.cursor
    const result = this.autoCorrect.checkAtCursor(fullText, cursor.offset)
    if (!result) return

    // 执行替换: 删除匹配文本 + 插入替换文本
    if (result.end > result.start) {
      this.commandManager.execute(new DeleteRangeCommand(
        generateCommandId(), Date.now(), 'user',
        paragraphPath, result.start, result.end,
      ))
    }
    this.commandManager.execute(new InsertTextCommand(
      generateCommandId(), Date.now(), 'user',
      paragraphPath, result.start, result.replacement,
    ))

    console.debug(`[AutoCorrect] "${fullText.slice(result.start, result.end)}" → "${result.replacement}"`)
  }

  /** 不可见字符显示切换 (TASK-475) */
  setShowInvisible(v: boolean): void {
    this.draw.showInvisible = v
    this.store.setShowInvisible(v)
  }
  getShowInvisible(): boolean { return this.draw.showInvisible }

  /**
   * 修订留痕显示切换 (契约 §12.13) — **纯视图开关**。
   *
   * 只影响绘制 (修订色 + 删除线), 不改文档、不改布局、不改序列化字节。
   * 与 `EditorMode.clean` 解耦: clean 是只读模式, 不是"留痕模式"。
   *
   * 与 setShowInvisible **不同**: 那个开关由调用方自己补一次 render (它只改绘制),
   * 而本开关改的是**布局产物** (删除线由布局期按开关派生, 见 LayoutEngine
   * .revisionViewOf), 所以这里必须自己走一趟重排 + 重绘。让调用方去补重排
   * 等于把"关标记后删除线还在"这个 bug 留给下一个人。
   */
  setShowRevisionMarks(v: boolean): void {
    if (this.draw.showRevisionMarks === v) return
    this.draw.showRevisionMarks = v
    this.store.setShowRevisionMarks(v)
    const state = this.store.state.runtime
    this.recomputeLayout()
    this.draw.render(this.pool, state)
  }
  getShowRevisionMarks(): boolean { return this.draw.showRevisionMarks }

  /** 修订追踪开关 (契约 §12.13) — 运行时状态, 不序列化 */
  setTrackChanges(on: boolean): void { this.trackChanges = on }
  isTrackingChanges(): boolean { return this.trackChanges }

  /** 当前修订者 (契约 §12.13) — 运行时状态, 不序列化; null 表示未设置 */
  setCurrentUser(user: RevisionUser | null): void {
    this.currentUser = user ? { name: user.name, ...(user.id ? { id: user.id } : {}) } : null
  }
  getCurrentUser(): RevisionUser | null {
    return this.currentUser ? { ...this.currentUser } : null
  }

  /** 本次命令执行唯一的修订上下文 (契约 §12.13) — 时钟只读这一次 */
  private revisionContext(): RevisionContext {
    return {
      tracking: this.trackChanges,
      ...(this.currentUser ? { user: this.currentUser } : {}),
      at: Date.now(),
    }
  }

  /**
   * 接受全部修订 (契约 §12.13) — 经命令, 可撤销。
   * @returns 实际处理的修订处数 (0 = 文档里没有修订)
   */
  acceptAllRevisions(): number { return this.decideRevisions('accept', { kind: 'all' }) }

  /** 拒绝全部修订 (契约 §12.13) — 待删文字恢复原状, 待插文字消失 */
  rejectAllRevisions(): number { return this.decideRevisions('reject', { kind: 'all' }) }

  /** 逐处接受 (PRD F14.2) — 只处理给定文字节点上的修订 */
  acceptRevisions(nodeIds: readonly string[]): number {
    return this.decideRevisions('accept', { kind: 'nodes', nodeIds })
  }
  /** 逐处拒绝 (PRD F14.2) */
  rejectRevisions(nodeIds: readonly string[]): number {
    return this.decideRevisions('reject', { kind: 'nodes', nodeIds })
  }

  private decideRevisions(
    decision: RevisionDecision, target: RevisionTarget,
  ): number {
    const cmd = new RevisionDecisionCommand(
      generateCommandId(), Date.now(), 'user', decision, target,
    )
    // 经 execute 而非 execCommand: 需要读回 decided (与 replaceAll 同一手法)
    this.commandManager.execute(cmd)
    return cmd.decided
  }

  /**
   * 列出文档中当前的修订处 (契约 §12.13) —— 审阅面板与逐处决定的共同入口。
   *
   * 带 `text`: 面板要显示"改的是哪段字", 否则 UI 会为了拿文字再造一个查询入口。
   */
  listRevisions(): RevisionListEntry[] {
    const out: RevisionListEntry[] = []
    for (const paraId of this.paragraphSpineIds()) {
      const para = this.pool.nodes.get(paraId) as { children?: readonly string[] } | undefined
      for (const childId of para?.children ?? []) {
        const node = this.pool.nodes.get(childId) as
          { type?: string; text?: string; revision?: RevisionMark } | undefined
        if (node?.type !== 'text' || !node.revision) continue
        out.push({
          nodeId: childId, paraId, paragraphPath: [this.doc.id, paraId],
          offset: this.pool.getCharOffset(paraId, childId, 0),
          type: node.revision.type, text: node.text ?? '',
          ...(node.revision.author !== undefined ? { author: node.revision.author } : {}),
          ...(node.revision.at !== undefined ? { at: node.revision.at } : {}),
        })
      }
    }
    return out
  }

  /** 全文档段落 (契约 §31 的受认可脊柱; 含全部页眉页脚变体) — 修订处理与列出的共同入口 */
  private paragraphSpineIds(): readonly string[] {
    const ids = new Set<string>(bodyParagraphSpine(this.doc, this.pool as never))
    for (const arr of hfContainers(this.doc)) {
      for (const id of arr) ids.add(id)
    }
    return [...ids]
  }

  /** 聚焦编辑器 */
  focus(): void { this.inputComposer.focus() }

  // ---- 查找替换 (委托 FindReplaceEngine) ----

  findAll(query: string, options?: FindOptions): MatchResult[] {
    return this.findReplace.findAll(query, this.doc, this.pool, options)
  }

  findNext(query: string, options?: FindOptions): MatchResult | null {
    const cursor = this.store.state.runtime.cursor
    return this.findReplace.findNext(query, cursor.paragraphPath, cursor.offset, this.doc, this.pool, options)
  }

  findPrevious(query: string, options?: FindOptions): MatchResult | null {
    const cursor = this.store.state.runtime.cursor
    return this.findReplace.findPrevious(query, cursor.paragraphPath, cursor.offset, this.doc, this.pool, options)
  }

  replace(query: string, replacement: string, result: MatchResult, options?: FindOptions): ReplaceRejection[] {
    const newText = this.findReplace.computeReplacement(query, result.matchedText, replacement, options)
    const cmd = new ReplaceTextCommand(
      generateCommandId(), Date.now(), 'user',
      [{
        paragraphPath: result.paragraphPath,
        startOffset: result.startOffset,
        endOffset: result.endOffset,
        newText,
      }],
    )
    this.commandManager.execute(cmd)
    // 契约 §26: 返回被拒绝的替换明细 (空 = 替换成功), 供 UI 表达「拒绝 + 理由」
    return [...cmd.rejected]
  }

  /** 全部替换结果: replaced = 成功替换节点数, rejected = 被拒绝明细 (含理由) */
  replaceAll(query: string, replacement: string, options?: FindOptions): { replaced: number; rejected: ReplaceRejection[] } {
    const results = this.findReplace.findAll(query, this.doc, this.pool, options)
    if (results.length === 0) return { replaced: 0, rejected: [] }

    const edits = results.map(r => ({
      paragraphPath: r.paragraphPath,
      startOffset: r.startOffset,
      endOffset: r.endOffset,
      newText: this.findReplace.computeReplacement(query, r.matchedText, replacement, options),
    }))
    const cmd = new ReplaceTextCommand(generateCommandId(), Date.now(), 'user', edits)
    this.commandManager.execute(cmd)
    // 契约 §26: replaced 取实际成功节点数, rejected 携带理由 (非静默失败)
    return { replaced: cmd.appliedCount, rejected: [...cmd.rejected] }
  }

  highlightAll(query: string, options?: FindOptions): MatchResult[] {
    return this.findReplace.highlightAll(query, this.doc, this.pool, options)
  }

  /** 为打印准备页面 — 返回每页 canvas dataURL 数组 */
  preparePrintPages(): string[] {
    const pages = this.draw.getPages()
    const result: string[] = []
    const surface = this.host.surface
    const dpr = surface.devicePixelRatio() || 1

    for (const page of pages) {
      const offscreen = surface.createOffscreen(page.width * dpr, page.height * dpr)
      const pctx = offscreen.ctx

      pctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      pctx.fillStyle = '#FFFFFF'
      pctx.fillRect(0, 0, page.width, page.height)

      // 渲染页面内容 (复用现有渲染管线)
      this.draw.renderPageToContext(pctx, page, page.width)
      result.push(offscreen.toDataURL('image/png'))
    }
    return result
  }

  /** 插入交叉引用 — 在当前光标位置创建 CrossReferenceNode */
  insertCrossReference(targetId: string, refType: string, displayText: string): void {
    const cursor = this.store.state.runtime.cursor
    if (cursor.paragraphPath.length === 0) return

    this.commandManager.execute(new InsertInlineNodeCommand(
      generateCommandId(), Date.now(), 'user',
      cursor.paragraphPath, cursor.offset,
      () => ({
        type: 'cross_reference' as const,
        id: generateCommandId(),
        refType, targetRef: targetId, displayText,
        font: 'SimSun', size: 16, bold: false, italic: false,
        underline: true, color: '#2563EB',  // 蓝色下划线表示链接
      } as unknown as BaseNode),
    ))
  }

  /** 插入分节符 — 在当前段落后创建 SectionBreak */
  insertSectionBreak(): void {
    const cursor = this.store.state.runtime.cursor
    if (cursor.paragraphPath.length === 0) return

    this.commandManager.execute(new InsertBlockCommand(
      generateCommandId(), Date.now(), 'user',
      cursor.paragraphPath,
      (pool) => {
        const breakNode = {
          type: 'section_break' as const,
          id: generateCommandId(),
          breakType: 'next_page' as const,
          nextPageSetup: { ...this.doc.pageSetup },
        } as unknown as BaseNode
        pool.addNode(breakNode)
        return breakNode
      },
      { withTrailingParagraph: true, moveCursorToTrailing: true },
    ))
  }

  /** 注册演示插件 (验证 PluginManager 系统) */
  getPluginManager(): PluginManager { return this.pluginManager }

  /**
   * 插件注册的工具栏动作 —— UI 经此渲染插件按钮。
   * 此前 getToolbarActions() 零调用, 插件注册的按钮无处可去 (接线审计 P2)。
   */
  getPluginToolbarActions(): ToolbarAction[] {
    return this.pluginManager.getToolbarActions()
  }

  // ---- AI 辅助 (契约 §12.15) ----

  /**
   * 注入/替换 AI Provider (功能级注入缝, 与 setDictionaries 同模式)。
   *
   * Provider 属于宿主 (平台实现), 引擎自身不触网 (§28); 传 null 显式关闭。
   * 与码表一样是 runtime-only: setDocument 换文档不会重置它。
   */
  setAIProvider(provider: AIProvider | null): void { this.ai.setProvider(provider) }
  /** 可披露的 Provider 元信息 (不含 Provider 对象与密钥) */
  getAIProviderInfo(): import('./ai/AITypes').AIProviderInfo | null { return this.ai.getProviderInfo() }

  /** 当前动作的可用性 (Provider / 能力 / 模式) —— UI 禁用判据 */
  getAIAvailability(action: AIAction): AIAvailability { return this.ai.availability(action) }

  /** 文本建议 (非流式) */
  runAITextAction(action: AITextAction, opts?: AITextRunOptions): Promise<AIResult<AITextSuggestion>> {
    return this.ai.runTextAction(action, opts)
  }

  /** 生成前预览将发送的源文本 (只读) */
  previewAITextAction(action: AITextAction, opts?: AITextRunOptions): AIResult<AITextPreview> {
    return this.ai.previewTextAction(action, opts)
  }

  /** 文本建议 (流式; Provider 无 stream 时自动退回非流式) */
  streamAITextAction(
    action: AITextAction,
    onDelta: (delta: string, accumulated: string) => void,
    opts?: AITextRunOptions,
  ): Promise<AIResult<AITextSuggestion>> {
    return this.ai.streamTextAction(action, onDelta, opts)
  }

  /** 应用文本建议 (一次 macro = 一个撤销单元; 现场变化返回 stale_range) */
  applyAITextSuggestion(
    suggestion: AITextSuggestion,
    replacementOverride?: string,
  ): AIResult<AITextApplyResult> {
    return this.ai.applyTextSuggestion(suggestion, replacementOverride)
  }

  /** 取消当前 AI 请求 (幂等) */
  cancelAI(): void { this.ai.cancel() }

  /** 字段抽取 (只生成建议, 不写文档) */
  extractAIFields(opts?: AIExtractOptions): Promise<AIResult<AIFieldExtraction>> {
    return this.ai.extractFields(opts)
  }

  /** 应用字段抽取结果 (经既有 setBoundValues, 一个撤销单元) */
  applyAIFieldExtraction(
    extraction: AIFieldExtraction,
    keys?: readonly string[],
    overrides?: AIFieldOverrides,
  ): AIResult<AIFieldApplyResult> {
    return this.ai.applyFieldExtraction(extraction, keys, overrides)
  }

  /** 语义质控审阅 (只读建议, 不写文档) */
  reviewAIQuality(opts?: AIReviewOptions): Promise<AIResult<AIQualityReview>> {
    return this.ai.reviewQuality(opts)
  }

  /**
   * 事务边界 (CommandManager RULE 11) —— 供需要"多条命令 = 一个撤销单元"的
   * 功能模块使用。用回调而不是暴露 begin/end: 调用方无法忘记 end, 也不会
   * 把后续无关命令吞进未闭合的事务。
   */
  runInMacro<T>(fn: () => T): T {
    this.commandManager.beginMacro()
    try {
      return fn()
    } finally {
      this.commandManager.endMacro()
    }
  }

  destroy(): void {
    this.ai.destroy()
    this.listeners = []
    this.detachContainer()
    this.detachGlobal()
    this.keyboardHandler.destroy()
    this.mouseHandler.destroy()
    this.inputComposer.destroy()
    this.draw.destroy()
    this.autoSave.destroy()
  }

  /** 获取 AutoSaveManager (供页面卸载时立即保存) */
  getAutoSave(): AutoSaveManager { return this.autoSave }
  getPerfMetrics(): PerformanceMetrics { return this.perfMetrics }

  /** 获取字体管理器 (字体注册等前向兼容访问) */
  getFontManager(): FontManager { return this.fontManager }
  /** 获取文本测量器 (测量/命中测试前向兼容访问) */
  getTextMeasurer(): TextMeasurer { return this.measurer }

  on(event: EditorEventType, cb: (...args: unknown[]) => void): void {
    this.listeners.push({ event, callback: cb })
  }
  off(event: EditorEventType, cb: (...args: unknown[]) => void): void {
    this.listeners = this.listeners.filter(l => !(l.event === event && l.callback === cb))
  }
  private notifyListeners(event: EditorEventType, ...args: unknown[]): void {
    // 文档内容/光标变化后, 在通知 React 监听器前先同步 UI 投影 (保证快照读取到最新值)
    if (event === 'contentChange') this.syncUiProjections()
    this.listeners.filter(l => l.event === event).forEach(l => {
      try { l.callback(...args) } catch (err) { console.error(`[Editor] "${event}" listener error:`, err) }
    })
  }
}

export type EditorEventType = 'ready' | 'contentChange' | 'modeChange' | 'selectionChange' | 'save'
export interface EditorListener { event: EditorEventType; callback: (...args: unknown[]) => void }

/**
 * 控件无缝内联编辑目标 (契约 §12.6) — 由 Draw.getControlEditTarget 产出,
 * 供 RuntimeControlOverlay 做透明无框的同字体编辑对齐。字段为 CSS px。
 */
export interface ControlEditTarget {
  /** 文本编辑内容区 (方括号框=括号内 / textarea=内容区), CSS px */
  textArea: { left: number; top: number; width: number; height: number; right: number }
  /** 文本基线相对内容区顶的高度 (ascent*scale), 供 line-height/垂直对齐 */
  ascentCss: number
  descentCss: number
  /** 字体真实行 ascent (CSS px) — overlay 用它抵消 DOM 输入框与 Canvas 的基线差 */
  lineAscentCss: number
  fontFamily: string
  /** overlay 应设的 css font-size = size*scale */
  fontSizeCss: number
  bold: boolean
  italic: boolean
  align: 'left' | 'center' | 'right'
  bracketOn: boolean
  affordance: 'dropdown' | 'calendar' | null
  color: string
  caretColor: string
  /** 空态占位名 (已剥方括号), 作 native placeholder */
  placeholderText: string
  empty: boolean
  writable: boolean
  masked: boolean
  minRows?: number
  /** 框内文本可用宽 (契约 §12.8) — overlay 编辑面的宽度上限 */
  availableWidth: number
}

/** IEditor 公共 API (SDK 集成面) */
export interface IEditor {
  getDocument(): DocumentTree
  setDocument(doc: DocumentTree): void
  setDictionaries(provider: DictionaryProvider | null): void
  execCommand(command: ICommand): void
  undo(): void; redo(): void
  canUndo(): boolean; canRedo(): boolean
  copy(): void; paste(): void
  cut(): void
  deleteSelectedRange(): boolean
  deleteNode(nodeId: string): boolean
  // ---- Section authoring (契约 §31.14) ----
  insertSection(opts?: {
    afterBlockId?: string; containerId?: string; index?: number
    withInitialParagraph?: boolean; sectionCode?: string
  }): string | null
  insertChildSection(sectionId: string, opts?: import('./command/commands/StructuralCommands').InsertSectionOpts): string | null
  selectSection(sectionId: string | null): void
  getSelectedSectionId(): string | null
  setSectionCode(sectionId: string, code?: string): boolean
  getSectionCode(sectionId: string): string | undefined
  moveSectionUp(sectionId: string): boolean
  moveSectionDown(sectionId: string): boolean
  moveSectionTo(sectionId: string, toParentId: string, toIndex: number): boolean
  listSections(): import('./document/selection/SelectionCollector').SectionTreeEntry[]
  getSectionClientRects(sectionId: string): import('./render/Draw').SectionPageRect[]
  setShowSectionStructure(show: boolean): void
  getShowSectionStructure(): boolean
  getActiveControlId(): string | null
  activateControl(nodeId: string | null): void
  deactivateControl(): void
  setControlValue(nodeId: string, value: ControlValue | undefined): ControlValueValidationResult
  getControlValue(nodeId: string): ControlValue | undefined
  getControlSnapshot(nodeId: string): ControlSnapshot | null
  // ---- 批量数据绑定 / 完整性闸门 (契约 §12.10 / §12.11) ----
  getBoundValues(opts?: {
    keyOf?: (element: ElementMeta | undefined) => string | undefined
  }): BoundValues
  setBoundValues(
    obj: Readonly<Record<string, ControlValue | undefined>>,
    opts?: {
      keyOf?: (element: ElementMeta | undefined) => string | undefined
      author?: string
    },
  ): BoundValuesWriteResult
  // ---- AI 辅助 (契约 §12.15) ----
  setAIProvider(provider: AIProvider | null): void
  getAIProviderInfo(): import('./ai/AITypes').AIProviderInfo | null
  getAIAvailability(action: AIAction): AIAvailability
  runAITextAction(action: AITextAction, opts?: AITextRunOptions): Promise<AIResult<AITextSuggestion>>
  previewAITextAction(action: AITextAction, opts?: AITextRunOptions): AIResult<AITextPreview>
  streamAITextAction(
    action: AITextAction,
    onDelta: (delta: string, accumulated: string) => void,
    opts?: AITextRunOptions,
  ): Promise<AIResult<AITextSuggestion>>
  applyAITextSuggestion(suggestion: AITextSuggestion, replacementOverride?: string): AIResult<AITextApplyResult>
  cancelAI(): void
  extractAIFields(opts?: AIExtractOptions): Promise<AIResult<AIFieldExtraction>>
  applyAIFieldExtraction(
    extraction: AIFieldExtraction,
    keys?: readonly string[],
    overrides?: AIFieldOverrides,
  ): AIResult<AIFieldApplyResult>
  reviewAIQuality(opts?: AIReviewOptions): Promise<AIResult<AIQualityReview>>
  // ---- 事务边界 ----
  runInMacro<T>(fn: () => T): T
  validateRequired(): CompletenessResult
  getElement(nodeId: string): ElementMeta | undefined
  computeControlScore(): ScoreResult
  getControlClientRect(nodeId: string): { left: number; top: number; width: number; height: number } | null
  getControlEditTarget(nodeId: string): ControlEditTarget | null
  getRegionControlIds(anchorNodeId: string): string[]
  getAdjacentControlId(nodeId: string, dir: 1 | -1): string | null
  applyControlConfig(
    nodeId: string,
    element: ElementMeta,
    definition?: TemplateDefinition,
    opts?: { clearValueIfIncompatible?: boolean },
  ): void
  toggleFormat(style: Partial<import('./document/core/DocumentModel').TextStyle>): void
  setParagraphStyle(style: Partial<import('./document/core/DocumentModel').ParagraphStyle>): void
  resolveContextAt(e: MouseEvent): import('./context/EditorContext').EditorContextSnapshot
  getWordCount(): { chars: number; words: number; paragraphs: number; selectedChars?: number; selectedWords?: number }
  on(event: EditorEventType, cb: (...args: unknown[]) => void): void
  off(event: EditorEventType, cb: (...args: unknown[]) => void): void
  destroy(): void
}
