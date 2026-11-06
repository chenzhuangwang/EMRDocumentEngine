// Copyright (c) 2026 陈庄旺.
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// SPDX-License-Identifier: MPL-2.0

// ================================================================
// AITypes — AI 辅助能力的公共类型 (契约 §12.15)
//
// 本模块只是**声明边界**，不实现任何平台访问：
//   - 引擎不发起网络请求 (不引用 fetch/XHR/WebSocket, §28)；
//   - AI 调用经注入的 AIProvider 进入 (功能级注入缝, 与 DictionaryProvider
//     同一模式; 刻意不塞进 EditorHost 六元组, §27.1)；
//   - 模型输出一律视为**不可信输入**：文本建议只进预览, 用户确认后才经
//     Command 落盘；字段抽取的值必须过既有的 validateControlValue (§12.6)。
//
// 错误用可判别联合返回, 预期状态 (未配置/选区不支持/建议过期) 不是异常。
// ================================================================

import type {
  ControlValue,
  ElementEnumOption,
  TextStyle,
} from '../document/core/DocumentModel'
import type { ControlType } from '../template/TemplateDefinition'
import type { ControlValueRejectReason } from '../document/control/ControlValue'
import type { BoundValuesWriteResult } from '../command/commands/SetBoundValuesCommand'

// ---- 能力与动作 ----

/** 文本动作 —— 对选区/光标所在段落生成替换文本 */
export type AITextAction =
  | 'polish'     // 润色
  | 'rewrite'    // 改写
  | 'expand'     // 扩写
  | 'shorten'    // 精简
  | 'continue'   // 续写 (光标处插入)
  | 'summarize'  // 摘要
  | 'custom'     // 自定义要求 (由调用方提供 instruction)

/** 对话框/工具栏可发起的全部 AI 动作 */
export type AIAction = AITextAction | 'extract' | 'review'

/** Provider 声明自己实现了哪些能力 */
export type AIProviderCapability = 'text' | 'extract' | 'review'

// ---- Provider 边界 ----

/**
 * Provider 的身份与披露信息。
 *
 * `network` 必须如实回答"这次调用会不会把文档内容送出本进程":
 * 外网模型为 true, 本地模型为 false。UI 据此决定是否显示首次使用告知。
 */
export interface AIProviderInfo {
  id: string
  label: string
  network: boolean
  capabilities: readonly AIProviderCapability[]
  /** 可选: 端点标识 (供 UI 披露实际目的地; 不得包含密钥) */
  endpoint?: string
}

/** 一次补全请求 —— 已由引擎组装好的 system/prompt, Provider 不得改写 */
export interface AICompletionRequest {
  system: string
  prompt: string
  /** 输出上限 (字符); Provider 应尽量遵守, 引擎仍会再校验 */
  maxTokens?: number
  temperature?: number
  /** 取消信号 —— Provider 应把它传给底层请求 */
  signal?: AbortSignal
}

export interface AIUsage {
  inputTokens?: number
  outputTokens?: number
}

export interface AICompletionResult {
  text: string
  usage?: AIUsage
}

/**
 * 引擎定义的 AI Provider 接口。
 *
 * 实现方在应用/宿主侧 (platform/ai), 引擎只调用它。`stream` 可选：
 * 有则文本动作优先流式；没有则退回 `complete`。
 */
export interface AIProvider {
  info(): AIProviderInfo
  complete(request: AICompletionRequest): Promise<AICompletionResult>
  stream?(request: AICompletionRequest): AsyncIterable<string>
}

// ---- 可用性与错误 ----

export type AIUnavailableReason =
  | 'provider_missing'      // 没注入 Provider
  | 'provider_unavailable'  // Provider.info() 抛错/不可用
  | 'capability_unsupported' // Provider 没声明该能力
  | 'mode_not_editable'     // 当前模式不允许写入 (只读/清洁/打印)
  | 'no_document'           // 没有可处理的文档/段落
  | 'empty_source'          // 选区/段落为空
  | 'unsupported_selection' // 跨容器/含非文本内联/过长等不支持形态
  | 'no_fields'             // 文档里没有可抽取的绑定字段

export type AIErrorReason =
  | AIUnavailableReason
  | 'request_failed'    // Provider 抛错或返回非 2xx
  | 'invalid_response'  // 模型输出无法解析/结构不符
  | 'invalid_instruction' // 自定义指令为空/过长 (文本动作 custom)
  | 'response_too_large' // 输出超过上限
  | 'aborted'           // 用户取消
  | 'timeout'           // 请求超时
  | 'stale_range'       // 文档在建议生成后被改动, 拒绝强行落盘
  | 'already_applied'   // 同一条建议已应用过 (防重复落盘)
  | 'apply_failed'      // 命令层拒绝 (如控件写锁)

export interface AIAvailability {
  ok: boolean
  reason?: AIUnavailableReason
  provider?: AIProviderInfo
}

export type AIResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: AIErrorReason; detail?: string }

// ---- 文本建议 ----

export interface AITextPoint {
  /** 恒为 2 元素 [documentRootId, paragraphId] (契约 §31.4) */
  paragraphPath: string[]
  offset: number
}

/**
 * 捕获的文本范围 —— 建议的"原始现场"。
 *
 * `original` 是捕获时该范围的**精确**文本 (paragraphTextInRange 口径:
 * 文本节点计 length, 非文本内联计 1 但不产出字符)。应用前必须重新读到
 * 同一串, 否则返回 stale_range —— 绝不覆盖用户已经改过的内容。
 */
export interface AITextRange {
  /** 捕获时文档的 id —— 换文档后旧建议一律 stale */
  documentId: string
  anchor: AITextPoint
  focus: AITextPoint
  original: string
  /** 捕获时整段文本 (续写/整段改写的前置条件) */
  paragraphText: string
  /** 捕获时池的结构版本 —— 续写插入点的前置条件 (任何编辑都会改名次) */
  structureVersion: number
  /** 捕获时段的文本样式 (插入新文字时沿用) */
  style?: TextStyle
}

export interface AITextSuggestion {
  /** 建议 id —— 应用一次即消费, 防止同一条建议重复落盘 */
  id: string
  action: AITextAction
  /** 自定义动作的原文指令 (仅 provenance; 不参与落盘) */
  instruction?: string
  providerId: string
  source: AITextRange
  replacement: string
  /** true = 无选区的续写: 应用时在光标处插入, 不删除原文 */
  insertOnly: boolean
  createdAt: number
}

export interface AITextRunOptions {
  /** 取消信号 (与 Editor.cancelAI 可同时使用) */
  signal?: AbortSignal
  /** 源文本上限 (字符); 超过返回 unsupported_selection, 不静默截断 */
  maxSourceChars?: number
  /** 请求超时 (ms); Provider 不理会 AbortSignal 也会按时结束 */
  timeoutMs?: number
  /** 仅 custom 动作使用: 用户自写的处理要求; 空/超长返回 invalid_instruction */
  instruction?: string
}

/** 文本输入所在区域 (供外发前披露) */
export type AITextRegion = 'body' | 'header' | 'footer' | 'cell'

/** 生成前的只读输入预览 —— UI 用它如实展示"将发送什么" */
export interface AITextPreview {
  sourceText: string
  /** 选区前上下文 (已脱敏, 最多 ~600 字符) */
  before: string
  /** 选区后上下文 (已脱敏, 最多 ~600 字符) */
  after: string
  insertOnly: boolean
  sourceChars: number
  region: AITextRegion
}

export interface AITextApplyResult {
  /** 实际替换/插入的字符数 */
  appliedChars: number
  /** true = 插入了新段落 (replacement 含换行) */
  multiline: boolean
}

// ---- 字段抽取 ----

/** 发给模型的单个字段规格 (只含可寻址、可写且非脱敏的控件) */
export interface AIFieldSpec {
  key: string
  name: string
  placeholder: string
  required: boolean
  masked: boolean
  controlType?: ControlType
  dataType?: string
  /** 多选 (checkbox) —— 提示词要求模型输出候选 value 的数组 */
  multiple?: boolean
  minLength?: number
  maxLength?: number
  scale?: number
  /** 枚举候选 (value 为机器码, name 为显示名) */
  options?: readonly ElementEnumOption[]
  /** 当前值 (原样); **不进入提示词**, 仅供本地预览与 stale 判定 */
  current?: ControlValue
  filled: boolean
}

export type AIFieldProposalStatus =
  | 'ready'          // 校验通过, 可应用
  | 'invalid'        // 值型/枚举/长度等被拒绝
  | 'skipped_filled' // 已填且未允许覆盖
  | 'readonly'       // 只读控件, 不参与写入
  | 'masked'         // 脱敏控件 (默认不发送/不写入)
  | 'empty'          // 模型没有给出值

/** 单个字段的抽取结果 —— 预览用的完整事实, 不含任何"猜一个" */
export interface AIFieldProposal {
  key: string
  nodeId: string
  name: string
  /**
   * 生成建议时的字段规格快照 (本地投影, 不发送给模型)。
   * 应用用户改写的建议值时, 仍用同一份规格重新走 normalize + validate。
   * 旧版/外部构造的 proposal 可能没有它; 此时改写值会被拒绝而不是猜测。
   */
  spec?: AIFieldSpec
  current?: ControlValue
  /** 当前值的显示形态 (枚举映射为显示名; 与屏幕同源) */
  currentDisplay?: string
  /** 模型给出的原始值 (未归一化) */
  raw?: unknown
  /** 校验通过后的规范值 (status='ready' 时有意义) */
  proposed?: ControlValue
  /** 规范值的显示形态 (枚举映射为显示名; 与屏幕同源) */
  proposedDisplay?: string
  status: AIFieldProposalStatus
  /** 拒绝/跳过的机器可读理由 */
  reason?: ControlValueRejectReason | 'ambiguous_key' | 'enum_name_ambiguous' | 'too_long'
  /** 模型用显示名命中 (预览里明示, 不是隐式转换) */
  matchedOptionName?: boolean
  /** 模型用字段名 (而非绑定键) 命中 */
  matchedByName?: boolean
}

/** 未参与抽取的字段 —— 必须如实报告, 不能静默消失 */
export type AIExclusionReason =
  | 'masked'
  | 'readonly'
  | 'not_editable'
  | 'formula'
  | 'duplicate'
  | 'empty_key'
  | 'not_body'

export interface AIExcludedField {
  key: string
  name: string
  reason: AIExclusionReason
}

export interface AIFieldExtraction {
  providerId: string
  /** 捕获时文档的 id —— 换文档后旧抽取结果一律 stale */
  documentId: string
  proposals: AIFieldProposal[]
  /** 因脱敏/只读/公式/撞键等原因未参与的字段 */
  excluded: AIExcludedField[]
  /** 本次是否获准包含脱敏字段 (应用时再次核对) */
  includeMasked: boolean
  /** 模型输出里不在字段清单中的键 (原样报告) */
  unmatched: string[]
  /** 文档里的重复绑定键 (§12.10.2: 一个都不写) */
  ambiguousKeys: string[]
  sourceChars: number
  sourceTruncated: boolean
  createdAt: number
}

export interface AIExtractOptions {
  /** 是否把脱敏字段发给模型 (默认 false —— 医疗数据默认不出域) */
  includeMasked?: boolean
  /** 是否允许覆盖已填字段 (默认 false —— 只补空) */
  overwriteFilled?: boolean
  /** 发送正文的字符上限 (默认 12000); 超过截断并在结果里明示 */
  maxSourceChars?: number
  signal?: AbortSignal
  timeoutMs?: number
}

/**
 * 用户在预览里改写的建议值 (key -> 原始输入)。
 * 应用时会重新 normalize + validateControlValue; 不是可信输入。
 */
export type AIFieldOverrides = Record<string, ControlValue>

/** 抽取应用结果 = 既有批量写入结果 + 建议过期键 */
export interface AIFieldApplyResult extends BoundValuesWriteResult {
  /** 生成建议后当前值已变化/控件已消失的键 —— 一个都不写 */
  staleKeys: string[]
}

// ---- 语义质控 (只读建议) ----

export type AIQualitySeverity = 'error' | 'warning' | 'info'

export interface AIQualityIssue {
  severity: AIQualitySeverity
  message: string
  /** 模型引用的原文 (可能为空) */
  quote?: string
  /** 引用能在文档中唯一定位时给出的位置 */
  paragraphPath?: string[]
  startOffset?: number
  /** exact = 唯一定位; ambiguous = 多处命中; none = 无法定位 */
  anchor: 'exact' | 'ambiguous' | 'none'
}

export interface AIQualityReview {
  providerId: string
  issues: AIQualityIssue[]
  sourceChars: number
  sourceTruncated: boolean
  /** 模型输出里结构不合法、未纳入 issues 的条目数 (不静默丢弃) */
  malformed: number
  /** 问题数超过接受上限 —— 只收前 N 条, 明示不完整 */
  issuesTruncated: boolean
  createdAt: number
}

export interface AIReviewOptions {
  maxSourceChars?: number
  signal?: AbortSignal
  timeoutMs?: number
}
