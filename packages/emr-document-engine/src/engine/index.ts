// Copyright (c) 2026 陈庄旺.
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// SPDX-License-Identifier: MPL-2.0

// ============================================================
// 引擎统一导出 (ModelD v20.34)
// ============================================================

// ---- Host 边界 (契约 §27) ----
export type { EditorHost, TextHost, FontHost, TextMeasurement, SurfaceHost, ViewportHost, CanvasSurface, LayerKind, InputHost, ImeSurface, CaretRect, ContainerListeners, GlobalListeners, PlatformHost, ClipboardHost, StorageHost } from './host/EditorHost'

export { Editor } from './Editor'
export { Draw } from './render/Draw'
export { TextMeasurer } from './layout/text/TextMeasurer'
export { LineBreaker } from './layout/line/LineBreaker'
export { PageBreaker } from './layout/page/PageBreaker'
export { TextParticle } from './render/particles/TextParticle'
export { SeparatorParticle } from './render/particles/SeparatorParticle'
export { ListParticle } from './render/particles/ListParticle'
export { CoordinateSystem } from './state/CoordinateSystem'
export { NodePool, buildNodePool, traversePool } from './document/core/NodePool'

// EventBus
export { EventBus } from './interaction/EventBus'
export type { EventPayloadMap, EngineEvent } from './interaction/EventBus'

// Layout
export { LayoutEngine } from './layout/core/LayoutEngine'
export type { LayoutConfig } from './layout/core/LayoutContext'
export type { LayoutResult } from './layout/core/LayoutResult'
export type { SLIFItem, SLIFPage, SLIF, SLIFRow, SLIFCell } from './layout/core/SLIF'
export {
  getFlatPageItems, CELL_PAD, TABLE_ROW_GAP, tableRowUnitHeight, tableHeaderRowsHeight,
} from './layout/core/SLIF'
export { resolveLineHeight, DEFAULT_FONT_METRICS } from './layout/text/FontMetrics'
export type { FontMetrics } from './layout/text/FontMetrics'

// Render
export { LayeredRenderer } from './render/LayeredRenderer'
export { HitTestIndex } from './render/HitTestIndex'
export type { SectionPageRect, CommentClientRect, TableClientRect } from './render/Draw'

// EditorRuntimeState
export {
  createDefaultRuntimeState,
} from './state/EditorRuntimeState'
export type {
  CursorState, SelectionState, SelectionGranularity,
  ViewState, EditorMode, IMEState,
  EditorRuntimeState,
} from './state/EditorRuntimeState'
export type { HistoryState } from './state/HistoryState'
export { EditorStore } from './state/EditorStore'
export type { EditorStoreState, SaveStatus } from './state/EditorStore'

// Command
export type {
  ICommand, CommandContext, StatePatch, SerializedCommand,
  MergeableCommand, InvalidationScope,
} from './command/ICommand'
export { PositionalCommand, generateCommandId } from './command/ICommand'
export { InsertTextCommand } from './command/commands/InsertTextCommand'
export { DeleteRangeCommand } from './command/commands/DeleteRangeCommand'
export { MacroCommand } from './command/commands/MacroCommand'
export { InsertImageCommand } from './command/commands/InsertImageCommand'
export { ReplaceTextCommand } from './command/commands/ReplaceTextCommand'
export type { ReplaceEdit, ReplaceRejection } from './command/commands/ReplaceTextCommand'
export { RevisionDecisionCommand } from './command/commands/RevisionDecisionCommand'
export type { RevisionDecision, RevisionTarget } from './command/commands/RevisionDecisionCommand'
export type { RevisionContext, RevisionUser, RevisionListEntry } from './revision/Revision'
export {
  RemoveNodesCommand,
  InsertInlineNodeCommand,
  InsertBlockCommand,
  InsertFootnoteCommand,
  CreateCommentCommand,
  AddCommentReplyCommand,
  ResolveCommentCommand,
  SetPageSetupCommand,
  EnsureHeaderFooterParagraphCommand,
  EnsureBodyParagraphCommand,
  EnsureCellParagraphCommand,
  TableStructureCommand,
  MoveBlockCommand,
  InsertSectionCommand,
  UpdateSectionCommand,
} from './command/commands/StructuralCommands'
export type { InsertSectionOpts } from './command/commands/StructuralCommands'
export { normalizeParagraph } from './command/commands/ParagraphUtils'
export { CommandUndoRedoStack } from './command/CommandUndoRedoStack'
export { CommandManager } from './command/CommandManager'

// FindReplace
export { FindReplaceEngine } from './FindReplaceEngine'
export type { FindOptions, MatchResult } from './FindReplaceEngine'

// TOC
export { TOCGenerator } from './render/TOCGenerator'
export type { TOCEntry, TOCConfig } from './render/TOCGenerator'

// Footnote
export { FootnoteLayout } from './layout/footnote/FootnoteLayout'
export type { FootnoteEntry, FootnoteConfig } from './layout/footnote/FootnoteLayout'

// ModelD — 树形文档模型
export {
  NodeType,
  DEFAULT_PAGE_SETUP,
  generateId,
  resetIdCounter,
  normalizeDocumentMetadata,
} from './document/core/DocumentModel'
export type {
  TextStyle, ParagraphStyle, ListStyle,
  ElementCode, ElementFormat, ElementEnums, ElementEnumOption, PrivacyConfig, ElementMeta, ControlValue,
  BaseNode, TextNode, SmartTextNode, ImageNode,
  BookmarkNode, CrossReferenceNode, FieldNode, FieldType,
  FootnoteRef, FootnoteContent, CommentMarker,
  InlineNode, Paragraph, Table, ColumnDefinition,
  TablePageBreakRule, TableRow, TableCell,
  SeparatorNode, SectionBreak, Section, SectionChild,
  BlockNode, BodyChild, FlowBody,
  CommentEntry, CommentThread,
  PageSetup, DocumentTree, HeaderFooterConfig, WatermarkConfig,
  DocumentMetadata,
  RevisionMark,
} from './document/core/DocumentModel'

// ModelD — 工具
export {
  createDocument, createParagraph, createTextNode, createSmartTextNode,
  createImageNode, createTable, createTableRow, createTableCell,
  createSimpleTable, createSeparatorNode, createSectionBreak, createSection,
  createFieldNode,
  insertAt, removeAt, findById, findByDE, findByInternal,
  takeSnapshot, restoreSnapshot, extractStyle, sameStyle, smartTextDisplayValue,
  controlValueDisplay,
} from './document/factory/ElementFormatter'

// ---- 文本度量与折行 (渲染/交互共用, 契约 §32 公共 API) ----
export { cumulativeCharWidths } from './layout/text/CharWidthHelper'
export type { CharWidthConfig } from './layout/text/CharWidthHelper'
export { wrapControlText } from './layout/text/TextWrap'

// ---- Runtime Control Value (契约 §12.6) ----
export { validateControlValue, isControlValueEmpty, isControlValueComplete, normalizeCheckboxValue, controlDisplayLength } from './document/control/ControlValue'
export type {
  ControlValuePermissions,
  ControlValueRejectReason,
  ControlValueValidationResult,
} from './document/control/ControlValue'
export { DictionaryStore } from './document/control/Dictionary'

// ---- 控件显示值 / 候选来源 / 数据元身份 (契约 §11 / §12.6.4) ----
// 显示值与候选的**唯一实现** —— 屏幕之外的消费方 (导出投影 §12.10.4、绑定 API
// §12.10) 都读这一份, 否则同一份文档在两个消费方眼里值不一样。
export { enumOptionsFor, resolveDisplay } from './document/control/ControlDisplay'
export type { DisplaySource, DisplayResult } from './document/control/ControlDisplay'
export { elementIdentity, defaultBindingKey } from './document/control/ElementIdentity'

// ---- 批量数据绑定投影 (契约 §12.10) ----
export { boundControlProjectionOf } from './document/control/ControlProjection'
export type {
  BoundItem, BoundDuplicate, BoundRegion, BoundValues, ControlProjection,
  ControlProjectionInput, ControlProjectionOptions, ProjectionPool,
} from './document/control/ControlProjection'
export { SetBoundValuesCommand } from './command/commands/SetBoundValuesCommand'
export type {
  BoundValuesWriteResult, BoundWriteApplied, BoundWriteAmbiguous,
  BoundWriteEntry, BoundWriteRejection,
} from './command/commands/SetBoundValuesCommand'

// ---- 完整性闸门 (契约 §12.11) ----
export { missingRequiredOf } from './document/control/CompletenessGate'
export type { CompletenessResult, MissingField } from './document/control/CompletenessGate'

// ---- 页眉页脚变体解析 (契约 §7.9) ----
export {
  hfArrayOf, ensureHfArray, trimHfArrayIfEmpty, isVariantEnabled, resolveVariantForPage,
  hfParagraphsForPage, hfParagraphsForExport, resolveHfParagraphLocation,
  isHeaderFooterParagraph, hfContainers,
} from './document/core/HeaderFooterRegions'
export type {
  HeaderFooterBand, HeaderFooterVariant, HfParagraphLocation,
} from './document/core/HeaderFooterRegions'

// ---- 文档遍历器 (契约 §31): 结构树 vs 逻辑文档流 ----
// 逻辑流 (按阅读顺序读) 的唯一实现。写路径 / 序列化 / 容器身份 / 归属解析
// 一律不得用它们 —— 那五类走结构树 `pool.getChildren` (契约 §31.2 Q9)。
export {
  bodyBlockSpine, bodyParagraphSpine,
  sectionsOf, sectionOf, sectionTreeOf,
  bodyParagraphCount, initialCursorParaPath,
  flattenTextContainers,
  nearestParagraphInSpine, BodySpineError,
} from './document/selection/SelectionCollector'
export type {
  SpinePool, SectionTreeEntry,
} from './document/selection/SelectionCollector'

// ---- 域代码显示文本 (渲染/导出共用) ----
export { resolveFieldText } from './document/factory/FieldFormatter'
export type { FieldTextContext } from './document/factory/FieldFormatter'
export type { DictionaryProvider } from './document/control/Dictionary'
export { SetControlValueCommand } from './command/commands/SetControlValueCommand'

// ---- R30+: Particles ----
export type { IParticle, RenderOptions } from './render/particles/IParticle'
export { ParticleRegistry, particleRegistry } from './render/particles/ParticleRegistry'
export { textParticle, separatorParticle, fieldParticle } from './render/particles/ParticleAdapters'
export { createControlParticle } from './render/particles/ControlParticle'
export { controlVisualRecipe, computeControlBox, CONTROL_BOX_PADDING, AFFORDANCE_WIDTH, AFFORDANCE_GAP, stripPlaceholderBrackets } from './document/control/ControlBox'
export type { ControlVisualRecipe } from './document/control/ControlBox'
export { createFootnoteParticle } from './render/particles/FootnoteParticle'
export { createImageParticle } from './render/particles/ImageParticle'
export { createTableParticle } from './render/particles/TableParticle'
export { createBarcodeParticle } from './render/particles/BarcodeParticle'

// ---- R30+: Engine modules ----
export { AutoSaveManager } from './AutoSaveManager'
export type { SaveEventType, SaveEventListener } from './AutoSaveManager'
export type { SaveSnapshot } from './host/EditorHost'
export { AutoCorrectEngine } from './AutoCorrectEngine'
export type { AutoCorrectRule } from './AutoCorrectEngine'
export { DocumentDiffer } from './DocumentDiffer'
export type { DiffResult, DiffOperation, TextChange } from './DocumentDiffer'

// ---- R30+: QC ----
export { QCEngine } from './qc/QCEngine'
export type { QCRule, QCIssue, QCResult, QCSeverity, QCGrade } from './qc/QCEngine'

// 控件量表评分 (契约 §12.6.2 layer E — 只读派生语义)
export { scoreControls } from './evaluation/ControlScorer'
export type { ScorableControl, ControlScoreItem, ScoreResult } from './evaluation/ControlScorer'

// 计算式 (契约 §12.12) —— **只出类型**, 不出函数。
// 作者化面 (配置弹框) 要按分类渲染错误、按结果渲染试算值, 于是需要 CalcResult /
// CalcErrorCode; 集成方实现自定义函数需要 CalcFunction。而 parseFormula /
// evaluateAst 这类内部件不出 —— §12.12.9 明写「作者化 UI MUST NOT 伸进
// evaluation/ 内部」, 唯一入口是 Editor.evaluateFormula / getComputedDisplay。
export type {
  CalcError, CalcErrorCode, CalcResult, CalcFunction, VisibilityDirective,
} from './evaluation/ExpressionEngine'

// ---- TemplateDefinition (契约 §12.1) ----
export { TemplateDefinitionStore } from './template/TemplateDefinition'
export type { TemplateDefinition, TemplateDefinitionMap, ControlType } from './template/TemplateDefinition'
export { controlTypeForDataType, controlTypeForMultiple } from './template/ControlTypeMapping'

// ---- PresentationStyle (契约 §2.2) ----
export { PresentationStyleStore } from './render/presentation/PresentationStyle'
export type { PresentationStyle, PresentationStyleMap } from './render/presentation/PresentationStyle'

// ---- TemplateImporter (契约 §12.2) ----
export { TemplateImporter, templateImporter, isExternalTemplate } from './import/TemplateImporter'
export type { TemplateImportResult } from './import/TemplateImporter'

// ---- R30+: System ----
export { EditorTheme } from './state/EditorTheme'
export type { ThemePreset, ThemeColors } from './state/EditorTheme'
export { locale, t } from './i18n/index'
export { LocaleManager, formatMessage } from './i18n/index'
export type { Locale, LocaleMessages, LocaleParams } from './i18n/index'
export { VirtualViewport, computeVisibleRange } from './layout/viewport/VirtualViewport'
export type { ViewportState, VisibleRange, VisibleRangeOptions, PageHeightLike } from './layout/viewport/VirtualViewport'
export { MemoryManager } from './layout/viewport/MemoryManager'
export type { MemoryStats } from './layout/viewport/MemoryManager'
export { PerformanceMetrics } from './PerformanceMetrics'
export type { PerfEntry, PerfSummary } from './PerformanceMetrics'
export {
  EditorErrorCode,
  safeRenderParticle, safeRenderPage, safeLoadDocument, safeAsync,
  setErrorReporter, reportError,
} from './ErrorRecovery'
export type { EditorError, ErrorReporter, PageRect, EditorErrorCode as EditorErrorCodeType } from './ErrorRecovery'

// ---- R30+: Font management ----
export { FontManager } from './layout/text/FontManager'
export type { FontDescriptor, FontVariant } from './layout/text/FontManager'
export { FontFallback } from './layout/text/FontFallback'
export type { FontRun } from './layout/text/FontFallback'
export { ScriptResolver, scriptResolver } from './layout/text/ScriptResolver'
export type { MultiLangFontConfig } from './layout/text/ScriptResolver'

// ---- R60+: Document management ----
export { ModelUpgrader, modelUpgrader } from './document/version/ModelUpgrader'
export type { VersionUpgrader, CompatibilityStatus, CompatibilityResult, VersionCompatibility } from './document/version/ModelUpgrader'
export type { EditorVersion } from './document/version/EditorVersion'
export { EDITOR_VERSION } from './document/version/EditorVersion'
export type { DocumentFormatVersion, SLIFVersion } from './document/version/DocumentFormatVersion'
export { CURRENT_DOCUMENT_VERSION, CURRENT_SLIF_VERSION, parseVersion, compareVersions, versionToString } from './document/version/DocumentFormatVersion'
export { loadDocument, loadDocumentFromObject, LoadError } from './document/io/DocumentLoader'
export type { DocumentLoadOptions, DocumentLoadResult } from './document/io/DocumentLoader'
// 文档序列化是 loadDocument 的对偶, 分发边界上必须同为公开 API —
// 否则外部消费方只能经 Editor.getSerializedDocument() 拿到字符串, 无法
// 在无 Editor 实例的场景 (服务端落库 / 批处理) 序列化 (§32)。
export { serializeDocument, collectDocumentNodes } from './document/io/DocumentSerializer'
export { MergeMatrix, buildMergeMatrix } from './document/table/MergeMatrix'
export type { CellSpan } from './document/table/MergeMatrix'

// ---- R60+: Security ----
export { SecurityChecker, sanitizeHtml, sanitizeText, isSafeHtml } from './security/SecurityConfig'
export type { EditorSecurityConfig } from './security/SecurityConfig'

// ---- R60+: Loaders ----
export {
  DocumentLoaderRegistry, documentLoaderRegistry,
} from './loaders/DocumentLoaderRegistry'
export type { IDocumentLoader, LoadResult } from './loaders/DocumentLoaderRegistry'

// ---- R60+: Plugins ----
export { PluginManager } from './plugins/PluginManager'
export type { IPlugin, PluginContext, ExtensionPoint, ToolbarAction } from './plugins/PluginManager'

// ---- IEditor 公共 API 接口 ----
export type {
  IEditor,
  EditorEventType,
} from './Editor'
export type { EditorListener } from './Editor'
export type { ControlSnapshot, ControlEditTarget } from './Editor'

// ---- 右键命中上下文 (契约 RULE 10) ----
export {
  buildContextSnapshot,
  isCoversPoint,
} from './context/EditorContext'
export type {
  EditorContextSnapshot, ContextFacts, TextHit,
  ContextRevisionFact, ContextSectionFact,
  TextContext, CellContext, TableContext, ImageContext,
  SeparatorContext, SectionBreakContext, SmartTextContext,
  HeaderFooterContext, BlankContext,
} from './context/EditorContext'

// ---- P0: 增量布局 + 增量分页 (TASK-482/485) ----
export { IncrementalLayout } from './layout/incremental/IncrementalLayout'
export type { CachedParagraphLayout } from './layout/incremental/IncrementalLayout'
export { PageStartTable } from './layout/page/PageStartTable'
export type { PageEntry } from './layout/page/PageStartTable'

// ---- TASK-511: BookmarkRenderer ----
export { BookmarkRenderer } from './render/BookmarkRenderer'
export type { ResolvedReference } from './render/BookmarkRenderer'

// ---- AI 辅助 (契约 §12.15) ----
// Provider 是宿主注入的接口; 引擎只编排与校验, 不触网 (§28)。
export { AI_COMMAND_AUTHOR } from './ai/AIAssistant'
export type {
  AIAction,
  AIAvailability,
  AICompletionRequest,
  AICompletionResult,
  AIErrorReason,
  AIExcludedField,
  AIExclusionReason,
  AIExtractOptions,
  AIFieldApplyResult,
  AIFieldExtraction,
  AIFieldOverrides,
  AIFieldProposal,
  AIFieldProposalStatus,
  AIFieldSpec,
  AIProvider,
  AIProviderCapability,
  AIProviderInfo,
  AIQualityIssue,
  AIQualityReview,
  AIQualitySeverity,
  AIResult,
  AIReviewOptions,
  AITextAction,
  AITextApplyResult,
  AITextPoint,
  AITextPreview,
  AITextRange,
  AITextRegion,
  AITextRunOptions,
  AITextSuggestion,
  AIUnavailableReason,
  AIUsage,
} from './ai/AITypes'
