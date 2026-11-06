// Copyright (c) 2026 陈庄旺.
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// SPDX-License-Identifier: MPL-2.0

// ================================================================
// AIAssistant — AI 辅助能力的编排层 (契约 §12.15)
//
// 本模块只做四件事:
//   1. 组装只读上下文 (AIContext) 与提示词 (AIPrompts);
//   2. 调用**注入的** AIProvider (引擎自身不触网, §28);
//   3. 把模型输出当作不可信输入解析、校验 (文本只生成建议, 字段过
//      validateControlValue);
//   4. 用户确认后经既有 Command 落盘 (文本 = 一次 macro = 一个撤销单元;
//      字段 = 既有 SetBoundValuesCommand)。
//
// 状态只有 provider 与当前取消器。建议本身不在这里持有 —— UI 拿到
// AITextSuggestion / AIFieldExtraction 自行保存, 避免第二个事实源 (§7.5)。
// ================================================================

import type { Editor } from '../Editor'
import { generateCommandId } from '../command/ICommand'
import { DeleteRangeCommand } from '../command/commands/DeleteRangeCommand'
import { InsertTextCommand } from '../command/commands/InsertTextCommand'
import { validateControlValue } from '../document/control/ControlValue'
import type { ControlValueRejectReason } from '../document/control/ControlValue'
import { resolveDisplay } from '../document/control/ControlDisplay'
import { paragraphTextLength } from '../document/selection/SelectionCollector'
import type {
  ControlValue,
  ElementEnumOption,
  ElementMeta,
} from '../document/core/DocumentModel'
import type { BoundItem } from '../document/control/ControlProjection'
import type {
  AIAction,
  AIAvailability,
  AIExtractOptions,
  AIFieldApplyResult,
  AIFieldExtraction,
  AIFieldOverrides,
  AIFieldProposal,
  AIFieldSpec,
  AIProvider,
  AIProviderCapability,
  AIProviderInfo,
  AIQualityIssue,
  AIQualityReview,
  AIResult,
  AIReviewOptions,
  AITextAction,
  AITextApplyResult,
  AITextPreview,
  AITextSuggestion,
  AITextRunOptions,
} from './AITypes'
import {
  buildExtractionInput,
  buildReviewInput,
  captureTextContext,
  exactParagraphText,
  revalidateTextRange,
  type AIExtractionInput,
} from './AIContext'
import {
  buildExtractionPrompt,
  buildReviewPrompt,
  buildTextPrompt,
} from './AIPrompts'

/** AI 落盘命令的作者标记 —— 让序列化命令流能区分"人输入"与"AI 建议已采纳" */
export const AI_COMMAND_AUTHOR = 'ai-assistant'

/** 单次生成的最大字符数 (防模型失控/恶意响应) */
const MAX_OUTPUT_CHARS = 20000
/** 自定义指令的最大长度 (用户输入, 不是文档数据) */
const MAX_INSTRUCTION_CHARS = 2000
/** 单条字段值/引用/说明的长度上限 */
const MAX_FIELD_VALUE_CHARS = 2000
const MAX_QUOTE_CHARS = 500
const MAX_MESSAGE_CHARS = 2000
/** 一次抽取最多接受的字段数 (与文档字段规模同量级) */
const MAX_FIELD_PROPOSALS = 500
/** 一次审阅最多接受的问题数 */
const MAX_ISSUES = 200
/** 数字字段允许的字符串形态 (不做通用 Number 强转, 避免 0x/1e 等意外) */
const NUMERIC_STRING = /^-?\d+(?:\.\d+)?$/

/** 危险键: JSON 里的原型污染载荷, 一律不进入写入记录 */
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/** 控制字符 (保留 \n \t) —— 模型输出里不应携带它们 */
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g

function sanitizeGeneratedText(raw: string): string {
  return stripFence(raw)
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL_CHARS, '')
}

/** 把 provider 调用与取消信号赛跑 —— Provider 不理会 AbortSignal 时也能按时结算 */
function raceAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<{ aborted: true } | { aborted: false; value: T }> {
  if (signal.aborted) return Promise.resolve({ aborted: true })
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      cleanup()
      resolve({ aborted: true })
    }
    const cleanup = (): void => signal.removeEventListener('abort', onAbort)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => { cleanup(); resolve({ aborted: false, value }) },
      (err) => { cleanup(); reject(err) },
    )
  })
}

function capabilityOf(action: AIAction): AIProviderCapability {
  if (action === 'extract') return 'extract'
  if (action === 'review') return 'review'
  return 'text'
}

function errorDetail(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err)
  return msg.length > 300 ? msg.slice(0, 300) : msg
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 去掉整段包裹的 markdown code fence。
 *
 * 只剥"第一行是 ``` 且最后一行是 ```"这种明确形态; 正文里正常的反引号
 * 不动。模型返回围栏是常见行为, 但不应把围栏当成文档文字写进去。
 */
function stripFence(raw: string): string {
  const text = raw.trim()
  const fenced = /^```[^\n]*\n([\s\S]*?)\n```$/.exec(text)
  if (fenced) return fenced[1].trim()
  return text
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
  const text = stripFence(raw)
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const parsed: unknown = JSON.parse(text.slice(start, end + 1))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

function parseJsonArray(raw: string): unknown[] | null {
  const text = stripFence(raw)
  const start = text.indexOf('[')
  const end = text.lastIndexOf(']')
  if (start < 0 || end <= start) return null
  try {
    const parsed: unknown = JSON.parse(text.slice(start, end + 1))
    return Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

function sameControlValue(a: ControlValue | undefined, b: ControlValue | undefined): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => v === b[i])
  }
  return a === b
}

interface NormalizedValue {
  value: unknown
  matchedOptionName?: boolean
  reason?: 'enum_name_ambiguous' | 'too_long'
}

/** 枚举候选的值/名索引 (名可能重复, 重复即拒绝, 不挑一个) */
function optionIndex(options: readonly ElementEnumOption[]): {
  values: Set<string>
  names: Map<string, string[]>
} {
  const values = new Set<string>()
  const names = new Map<string, string[]>()
  for (const o of options) {
    values.add(o.value)
    const arr = names.get(o.name)
    if (arr) arr.push(o.value)
    else names.set(o.name, [o.value])
  }
  return { values, names }
}

/**
 * 模型原始值 → 校验前的规范形态 (只做可解释的边界归一化):
 *   - 枚举: 机器码原样; 显示名唯一命中 → 换成机器码 (并明示 matchedOptionName);
 *     显示名撞名 → 拒绝 (enum_name_ambiguous);
 *   - 数字字段: 纯十进制字符串 → number (预览里显示为规范值);
 *   - 其余原样交给 validateControlValue。
 */
function normalizeValue(
  raw: unknown,
  spec: AIFieldSpec,
  options: readonly ElementEnumOption[] | undefined,
): NormalizedValue {
  if (typeof raw === 'string' && raw.length > MAX_FIELD_VALUE_CHARS) return { value: raw, reason: 'too_long' }
  if (Array.isArray(raw) && raw.length > 100) return { value: raw, reason: 'too_long' }

  if (spec.dataType === 'N' && typeof raw === 'string' && NUMERIC_STRING.test(raw)) {
    return { value: Number(raw) }
  }

  if (!options || options.length === 0) return { value: raw }
  const index = optionIndex(options)

  const convertOne = (v: unknown): NormalizedValue => {
    if (typeof v !== 'string') return { value: v }
    if (index.values.has(v)) return { value: v }
    const byName = index.names.get(v)
    if (byName?.length === 1) return { value: byName[0], matchedOptionName: true }
    if (byName && byName.length > 1) return { value: v, reason: 'enum_name_ambiguous' }
    return { value: v }
  }

  if (Array.isArray(raw)) {
    let nameMatched = false
    const out: unknown[] = []
    for (const v of raw) {
      const one = convertOne(v)
      if (one.reason === 'enum_name_ambiguous') return { value: raw, reason: 'enum_name_ambiguous' }
      if (one.matchedOptionName) nameMatched = true
      out.push(one.value)
    }
    return { value: out, ...(nameMatched ? { matchedOptionName: true } : {}) }
  }

  return convertOne(raw)
}

/**
 * AIAssistant 是 per-Editor 的功能模块 (Editor 构造时创建, 与 FormatPainter
 * 同模式)。Provider 由宿主经 Editor.setAIProvider 注入, setDocument 不移除。
 */
export class AIAssistant {
  private readonly editor: Editor
  private provider: AIProvider | null = null
  private active: AbortController | null = null
  /** 外部 AbortSignal 的 detach 与所属 controller —— 只清理自己的请求 */
  private activeCleanup: { ctrl: AbortController; detach: () => void } | null = null
  /** 当前请求是否因超时被中止 —— 决定返回 timeout 还是 aborted */
  private activeTimedOut = false
  /** 已应用过的建议 id —— 同一条建议不得重复落盘 */
  private readonly appliedSuggestions = new Set<string>()

  constructor(editor: Editor) {
    this.editor = editor
  }

  // ---- Provider 生命周期 ----

  setProvider(provider: AIProvider | null): void {
    this.cancel()
    this.provider = provider
  }

  /** 只返回可披露的 Provider 元信息 —— 不把带密钥的 Provider 对象暴露给 UI/SDK */
  getProviderInfo(): AIProviderInfo | null {
    return this.infoOf(this.provider)
  }

  private infoOf(provider: AIProvider | null): AIProviderInfo | null {
    if (!provider) return null
    try {
      return provider.info()
    } catch {
      return null
    }
  }

  /** 取消当前请求 (幂等) */
  cancel(): void {
    this.active?.abort()
    this.active = null
    this.activeCleanup?.detach()
    this.activeCleanup = null
  }

  destroy(): void {
    this.cancel()
    this.appliedSuggestions.clear()
    this.provider = null
  }

  /**
   * 可用性投影 (工具栏/对话框的禁用判据)。
   *
   * 只回答 coarse 事实; 具体选区/字段问题由 run 时的 capture 返回更精确的
   * reason (unsupported_selection / no_fields 等)。
   */
  availability(action: AIAction): AIAvailability {
    const provider = this.provider
    if (!provider) return { ok: false, reason: 'provider_missing' }
    const info = this.infoOf(provider)
    if (!info) return { ok: false, reason: 'provider_unavailable' }
    if (!info.capabilities.includes(capabilityOf(action))) {
      return { ok: false, reason: 'capability_unsupported', provider: info }
    }
    if (!this.modeAllows(action)) {
      return { ok: false, reason: 'mode_not_editable', provider: info }
    }
    if (action !== 'review' && this.editor.getStore().state.document === null) {
      return { ok: false, reason: 'no_document', provider: info }
    }
    return { ok: true, provider: info }
  }

  private modeAllows(action: AIAction): boolean {
    const mode = this.editor.getStore().state.runtime.view.mode
    if (action === 'review') return true
    if (action === 'extract') return mode === 'edit' || mode === 'form'
    return mode === 'edit'
  }

  // ---- 文本动作 ----

  /**
   * 生成前的只读预览: 同一套 capture 规则, 但不调用 Provider。
   * UI 在请求前用它展示将发送的源文本, 并提前暴露不支持的选区。
   */
  previewTextAction(action: AITextAction, opts?: AITextRunOptions): AIResult<AITextPreview> {
    const captured = captureTextContext(this.editor, action, opts)
    if (!captured.ok) return captured
    return {
      ok: true,
      value: {
        sourceText: captured.value.sourceText,
        before: captured.value.before,
        after: captured.value.after,
        insertOnly: captured.value.insertOnly,
        sourceChars: captured.value.sourceText.length,
        region: captured.value.region,
      },
    }
  }

  async runTextAction(
    action: AITextAction,
    opts?: AITextRunOptions,
  ): Promise<AIResult<AITextSuggestion>> {
    return this.runText(action, undefined, opts)
  }

  /**
   * 流式版本 —— onDelta 逐块回调 (delta, accumulated)。
   * Provider 没有 stream 时自动退回 complete (不假装有流)。
   */
  async streamTextAction(
    action: AITextAction,
    onDelta: (delta: string, accumulated: string) => void,
    opts?: AITextRunOptions,
  ): Promise<AIResult<AITextSuggestion>> {
    return this.runText(action, onDelta, opts)
  }

  private async runText(
    action: AITextAction,
    onDelta: ((delta: string, accumulated: string) => void) | undefined,
    opts?: AITextRunOptions,
  ): Promise<AIResult<AITextSuggestion>> {
    const available = this.availability(action)
    if (!available.ok) return { ok: false, reason: available.reason ?? 'provider_missing' }

    // custom 的指令是用户输入, 与文档数据分开校验: 空/超长在触网前拒绝。
    const instruction = action === 'custom' ? (opts?.instruction ?? '').trim() : undefined
    if (action === 'custom') {
      if (!instruction) return { ok: false, reason: 'invalid_instruction', detail: 'empty' }
      if (instruction.length > MAX_INSTRUCTION_CHARS) {
        return { ok: false, reason: 'invalid_instruction', detail: 'too_long' }
      }
    }

    const captured = captureTextContext(this.editor, action, opts)
    if (!captured.ok) return captured

    const provider = this.provider
    const info = this.infoOf(provider)
    if (!provider || !info) return { ok: false, reason: 'provider_unavailable' }

    const prompt = buildTextPrompt(action, captured.value, instruction)
    const ctrl = this.beginRequest(opts?.signal, opts?.timeoutMs)
    let replacement = ''

    try {
      if (onDelta && provider.stream) {
        const iterator = provider.stream({ ...prompt, signal: ctrl.signal })[Symbol.asyncIterator]()
        while (true) {
          const step = await raceAbort(iterator.next(), ctrl.signal)
          if (step.aborted) {
            await iterator.return?.(undefined).catch(() => { /* best effort */ })
            return { ok: false, reason: this.abortReason() }
          }
          if (step.value.done) break
          const delta = step.value.value
          if (typeof delta !== 'string') return { ok: false, reason: 'invalid_response' }
          replacement += delta
          if (replacement.length > MAX_OUTPUT_CHARS) {
            await iterator.return?.(undefined).catch(() => { /* best effort */ })
            return { ok: false, reason: 'response_too_large' }
          }
          onDelta(delta, replacement)
        }
      } else {
        const outcome = await raceAbort(
          provider.complete({ ...prompt, signal: ctrl.signal }),
          ctrl.signal,
        )
        if (outcome.aborted) return { ok: false, reason: this.abortReason() }
        replacement = outcome.value.text
      }

      replacement = sanitizeGeneratedText(replacement)
      if (replacement.length > MAX_OUTPUT_CHARS) {
        return { ok: false, reason: 'response_too_large' }
      }
      if (replacement.trim().length === 0) return { ok: false, reason: 'invalid_response' }

      return {
        ok: true,
        value: {
          id: generateCommandId(),
          action,
          ...(instruction !== undefined ? { instruction } : {}),
          providerId: info.id,
          source: captured.value.range,
          replacement,
          insertOnly: captured.value.insertOnly,
          createdAt: Date.now(),
        },
      }
    } catch (err) {
      if (ctrl.signal.aborted) return { ok: false, reason: this.abortReason() }
      return { ok: false, reason: 'request_failed', detail: errorDetail(err) }
    } finally {
      this.endRequest(ctrl)
    }
  }

  /**
   * 应用文本建议 —— 一次 macro = 一个撤销单元。
   *
   * 应用前重新核对捕获现场 (revalidateTextRange): 文档在生成期间变过就
   * 返回 stale_range, 绝不覆盖用户已经改过的内容。replacementOverride 供
   * UI 让用户在预览里手工修改后再应用。
   */
  applyTextSuggestion(
    suggestion: AITextSuggestion,
    replacementOverride?: string,
  ): AIResult<AITextApplyResult> {
    if (this.editor.getStore().state.runtime.view.mode !== 'edit') {
      return { ok: false, reason: 'mode_not_editable' }
    }
    if (this.appliedSuggestions.has(suggestion.id)) {
      return { ok: false, reason: 'already_applied' }
    }
    const replacement = sanitizeGeneratedText(replacementOverride ?? suggestion.replacement)
    if (replacement.length > MAX_OUTPUT_CHARS) return { ok: false, reason: 'response_too_large' }
    if (replacement.trim().length === 0) return { ok: false, reason: 'invalid_response' }

    const pool = this.editor.getPool()
    const style = suggestion.source.style

    if (suggestion.insertOnly) {
      if (suggestion.source.documentId !== this.editor.getDocument().id) {
        return { ok: false, reason: 'stale_range' }
      }
      const path = suggestion.source.anchor.paragraphPath
      const paraId = path[path.length - 1]
      if (!paraId || !pool.nodes.get(paraId)) return { ok: false, reason: 'stale_range' }
      if (pool.structureVersion !== suggestion.source.structureVersion) {
        return { ok: false, reason: 'stale_range' }
      }
      const current = exactParagraphText(pool, paraId)
      if (current !== suggestion.source.paragraphText) return { ok: false, reason: 'stale_range' }
      if (suggestion.source.anchor.offset > paragraphTextLength(pool, paraId)) {
        return { ok: false, reason: 'stale_range' }
      }

      this.editor.execCommand(new InsertTextCommand(
        generateCommandId(), Date.now(), AI_COMMAND_AUTHOR,
        path, suggestion.source.anchor.offset, replacement, style,
      ))
      this.appliedSuggestions.add(suggestion.id)
      this.editor.focus()
      return { ok: true, value: { appliedChars: replacement.length, multiline: replacement.includes('\n') } }
    }

    if (suggestion.source.documentId !== this.editor.getDocument().id) {
      return { ok: false, reason: 'stale_range' }
    }
    const revalidated = revalidateTextRange(this.editor, suggestion.source)
    if (!revalidated.ok) return revalidated
    const { segments } = revalidated.value

    const outcome = this.editor.runInMacro<'ok' | 'delete_failed' | 'no_cursor'>(() => {
      if (segments.length === 1) {
        const seg = segments[0]
        const len = paragraphTextLength(pool, seg.paraId)
        const start = Math.min(seg.start, len)
        const end = Math.min(seg.end, len)
        const path = suggestion.source.anchor.paragraphPath
        if (end > start) {
          this.editor.execCommand(new DeleteRangeCommand(
            generateCommandId(), Date.now(), AI_COMMAND_AUTHOR, path, start, end,
          ))
        }
        // 换行语义: replacement 里的 \n 走 InsertTextCommand 的软换行
        // (与 Shift+Enter 同一条路径), 不拆段。
        this.editor.execCommand(new InsertTextCommand(
          generateCommandId(), Date.now(), AI_COMMAND_AUTHOR, path, start, replacement, style,
        ))
        return 'ok'
      }

      // 多段: 用捕获的选区执行既有 deleteSelectedRange, 再把光标处的插入并入同一 macro
      this.editor.getStore().setSelection({
        anchor: { ...suggestion.source.anchor, visible: true },
        focus: { ...suggestion.source.focus, visible: true },
        active: true,
        granularity: 'character',
      })
      if (!this.editor.deleteSelectedRange()) return 'delete_failed'
      const cursor = this.editor.getStore().state.runtime.cursor
      if (cursor.paragraphPath.length === 0) return 'no_cursor'
      this.editor.execCommand(new InsertTextCommand(
        generateCommandId(), Date.now(), AI_COMMAND_AUTHOR,
        cursor.paragraphPath, cursor.offset, replacement, style,
      ))
      return 'ok'
    })

    if (outcome !== 'ok') return { ok: false, reason: 'apply_failed', detail: outcome }
    this.appliedSuggestions.add(suggestion.id)
    this.editor.focus()
    return { ok: true, value: { appliedChars: replacement.length, multiline: replacement.includes('\n') } }
  }

  // ---- 字段抽取 ----

  async extractFields(opts?: AIExtractOptions): Promise<AIResult<AIFieldExtraction>> {
    const available = this.availability('extract')
    if (!available.ok) return { ok: false, reason: available.reason ?? 'provider_missing' }

    const input = buildExtractionInput(this.editor, opts)
    if (!input.ok) return input

    // 没有可抽取字段时不必调用模型 —— 但 excluded 仍要如实返回, 不能静默变 no_fields
    if (input.value.specs.length === 0) {
      return {
        ok: true,
        value: {
          providerId: this.getProviderInfo()?.id ?? '',
          documentId: this.editor.getDocument().id,
          proposals: [],
          excluded: input.value.excluded,
          includeMasked: input.value.includeMasked,
          unmatched: [],
          ambiguousKeys: input.value.ambiguousKeys,
          sourceChars: 0,
          sourceTruncated: false,
          createdAt: Date.now(),
        },
      }
    }

    const provider = this.provider
    const info = this.infoOf(provider)
    if (!provider || !info) return { ok: false, reason: 'provider_unavailable' }
    const prompt = buildExtractionPrompt(input.value)
    const ctrl = this.beginRequest(opts?.signal, opts?.timeoutMs)

    try {
      const outcome = await raceAbort(
        provider.complete({ ...prompt, signal: ctrl.signal }),
        ctrl.signal,
      )
      if (outcome.aborted) return { ok: false, reason: this.abortReason() }
      const result = outcome.value
      if (result.text.length > MAX_OUTPUT_CHARS) return { ok: false, reason: 'response_too_large' }
      const parsed = parseJsonObject(result.text)
      if (!parsed) return { ok: false, reason: 'invalid_response' }
      return { ok: true, value: this.buildExtraction(parsed, input.value, info.id) }
    } catch (err) {
      if (ctrl.signal.aborted) return { ok: false, reason: this.abortReason() }
      return { ok: false, reason: 'request_failed', detail: errorDetail(err) }
    } finally {
      this.endRequest(ctrl)
    }
  }

  private buildExtraction(
    parsed: Record<string, unknown>,
    input: AIExtractionInput,
    providerId: string,
  ): AIFieldExtraction {
    // 当前投影用于拿 nodeId / element / 候选 (与发送给模型的是同一份快照口径)
    const items = this.editor.getBoundValues().items
    const itemByKey = new Map<string, BoundItem>()
    for (const item of items) {
      if (item.key === '') continue
      if (itemByKey.has(item.key)) itemByKey.delete(item.key) // 撞键: 不可寻址
      else itemByKey.set(item.key, item)
    }

    const specByKey = new Map<string, AIFieldSpec>()
    const specsByName = new Map<string, AIFieldSpec[]>()
    for (const spec of input.specs) {
      specByKey.set(spec.key, spec)
      if (spec.name) {
        const arr = specsByName.get(spec.name)
        if (arr) arr.push(spec)
        else specsByName.set(spec.name, [spec])
      }
    }

    const proposals: AIFieldProposal[] = []
    const unmatched: string[] = []
    const keys = Object.keys(parsed)

    for (const key of keys) {
      if (UNSAFE_KEYS.has(key)) continue
      if (proposals.length >= MAX_FIELD_PROPOSALS) {
        unmatched.push(key)
        continue
      }
      let spec = specByKey.get(key)
      let matchedByName = false
      if (!spec) {
        const byName = specsByName.get(key)
        if (byName && byName.length === 1) {
          spec = byName[0]
          matchedByName = true
        }
      }
      if (!spec) {
        unmatched.push(key)
        continue
      }

      const item = itemByKey.get(spec.key)
      if (!item) {
        unmatched.push(key)
        continue
      }

      const raw = parsed[key]
      const proposal: AIFieldProposal = {
        key: spec.key,
        nodeId: item.nodeId,
        name: spec.name,
        spec,
        currentDisplay: item.display,
        ...(spec.current !== undefined ? { current: spec.current } : {}),
        raw,
        status: 'empty',
        ...(matchedByName ? { matchedByName: true } : {}),
      }

      if (spec.filled && !input.overwriteFilled) {
        proposal.status = 'skipped_filled'
        proposals.push(proposal)
        continue
      }

      const normalized = normalizeValue(raw, spec, item.enumOptions ?? undefined)
      if (normalized.reason) {
        proposal.status = 'invalid'
        proposal.reason = normalized.reason
        proposals.push(proposal)
        continue
      }
      if (normalized.matchedOptionName) proposal.matchedOptionName = true

      const element = this.editor.getElement(item.nodeId)
      if (!element) {
        proposal.status = 'invalid'
        proposal.reason = 'type_mismatch'
        proposals.push(proposal)
        continue
      }
      const validation = validateControlValue(
        normalized.value,
        element as ElementMeta,
        { editable: true },
        item.enumOptions ?? undefined,
      )
      if (!validation.ok) {
        proposal.status = 'invalid'
        proposal.reason = validation.reason
        proposals.push(proposal)
        continue
      }
      if (validation.value === undefined) {
        proposal.status = 'empty'
        proposals.push(proposal)
        continue
      }
      proposal.status = 'ready'
      proposal.proposed = validation.value
      proposal.proposedDisplay = resolveDisplay(
        validation.value,
        item.placeholder,
        item.enumOptions ?? null,
      ).display
      proposals.push(proposal)
    }

    return {
      providerId,
      documentId: this.editor.getDocument().id,
      proposals,
      excluded: input.excluded,
      includeMasked: input.includeMasked,
      unmatched,
      ambiguousKeys: input.ambiguousKeys,
      sourceChars: input.sourceChars,
      sourceTruncated: input.sourceTruncated,
      createdAt: Date.now(),
    }
  }

  /**
   * 应用字段抽取结果。
   *
   * 只写 status='ready' 且被调用方选中的键; 写入前逐个核对 nodeId 与当前值
   * (生成后用户改过 → staleKeys, 一个都不写)。实际落地仍走
   * Editor.setBoundValues —— 同一道 validateControlValue 边界, 不是一个键一个键
   * 绕过去。
   */
  applyFieldExtraction(
    extraction: AIFieldExtraction,
    keys?: readonly string[],
    overrides?: AIFieldOverrides,
  ): AIResult<AIFieldApplyResult> {
    const mode = this.editor.getStore().state.runtime.view.mode
    if (mode !== 'edit' && mode !== 'form') return { ok: false, reason: 'mode_not_editable' }
    if (extraction.documentId !== this.editor.getDocument().id) {
      return { ok: false, reason: 'stale_range' }
    }

    const selected = keys ? new Set(keys) : null
    const items = this.editor.getBoundValues().items
    const byKey = new Map<string, BoundItem[]>()
    for (const item of items) {
      if (item.key === '') continue
      const arr = byKey.get(item.key)
      if (arr) arr.push(item)
      else byKey.set(item.key, [item])
    }

    const staleKeys: string[] = []
    const rejectedOverrides: Array<{ key: string; reason: ControlValueRejectReason }> = []
    const record: Record<string, ControlValue | undefined> = Object.create(null)

    for (const proposal of extraction.proposals) {
      if (proposal.status !== 'ready') continue
      if (selected && !selected.has(proposal.key)) continue
      const candidates = byKey.get(proposal.key)
      if (!candidates || candidates.length !== 1) {
        staleKeys.push(proposal.key)
        continue
      }
      const item = candidates[0]
      if (item.nodeId !== proposal.nodeId || !sameControlValue(item.value, proposal.current)) {
        staleKeys.push(proposal.key)
        continue
      }
      // 生成后权限/脱敏/公式可能变化: 应用前再核一次, 绝不用旧预览写新状态
      const definition = this.editor.getControlDefinition(item.nodeId)
      if (
        item.readonly
        || (item.masked && !extraction.includeMasked)
        || definition?.editable === false
        || definition?.formula
      ) {
        staleKeys.push(proposal.key)
        continue
      }

      // 用户改写的建议值仍走与模型原值完全相同的 normalize + validate 边界。
      // 预览不是可信输入; 不合法就进 rejected, 不静默截断/强转。
      if (overrides && Object.prototype.hasOwnProperty.call(overrides, proposal.key)) {
        if (!proposal.spec) {
          rejectedOverrides.push({ key: proposal.key, reason: 'type_mismatch' })
          continue
        }
        const element = this.editor.getElement(item.nodeId)
        if (!element) {
          rejectedOverrides.push({ key: proposal.key, reason: 'type_mismatch' })
          continue
        }
        // 用**当前** element 的格式约束覆盖生成时的快照: 生成后模板定义
        // 可能变过, 改写值必须按落盘时的规则校验 (setBoundValues 还会再校验)。
        const format = element.format
        const currentSpec: AIFieldSpec = {
          ...proposal.spec,
          ...(format?.dataType ? { dataType: format.dataType } : {}),
          ...(format?.enums?.multiple === true ? { multiple: true } : {}),
          ...(format?.minLength !== undefined ? { minLength: format.minLength } : {}),
          ...(format?.maxLength !== undefined ? { maxLength: format.maxLength } : {}),
          ...(format?.scale !== undefined ? { scale: format.scale } : {}),
          ...(item.enumOptions ? { options: item.enumOptions } : {}),
        }
        const normalized = normalizeValue(
          overrides[proposal.key],
          currentSpec,
          item.enumOptions ?? undefined,
        )
        if (normalized.reason) {
          // BoundValuesWriteResult 的理由码是 ControlValue 的封闭集合; 把
          // 预览层特有的两个理由映射到最接近的既有码 (仍如实拒绝)。
          const reason: ControlValueRejectReason = normalized.reason === 'enum_name_ambiguous'
            ? 'enum_value_not_allowed'
            : 'string_length_out_of_range'
          rejectedOverrides.push({ key: proposal.key, reason })
          continue
        }
        const validation = validateControlValue(
          normalized.value,
          element as ElementMeta,
          { editable: true },
          item.enumOptions ?? undefined,
        )
        if (!validation.ok) {
          rejectedOverrides.push({ key: proposal.key, reason: validation.reason })
          continue
        }
        record[proposal.key] = validation.value
        continue
      }

      record[proposal.key] = proposal.proposed
    }

    if (Object.keys(record).length === 0) {
      return {
        ok: true,
        value: {
          applied: [],
          rejected: rejectedOverrides,
          ambiguous: [],
          unmatched: [],
          staleKeys,
        },
      }
    }

    const written = this.editor.setBoundValues(record, { author: AI_COMMAND_AUTHOR })
    this.editor.focus()
    return {
      ok: true,
      value: {
        ...written,
        rejected: [...written.rejected, ...rejectedOverrides],
        staleKeys,
      },
    }
  }

  // ---- 语义质控 (只读) ----

  async reviewQuality(opts?: AIReviewOptions): Promise<AIResult<AIQualityReview>> {
    const available = this.availability('review')
    if (!available.ok) return { ok: false, reason: available.reason ?? 'provider_missing' }

    const input = buildReviewInput(this.editor, opts)
    if (!input.ok) return input

    const provider = this.provider
    const info = this.infoOf(provider)
    if (!provider || !info) return { ok: false, reason: 'provider_unavailable' }
    const prompt = buildReviewPrompt(input.value)
    const ctrl = this.beginRequest(opts?.signal, opts?.timeoutMs)

    try {
      const outcome = await raceAbort(
        provider.complete({ ...prompt, signal: ctrl.signal }),
        ctrl.signal,
      )
      if (outcome.aborted) return { ok: false, reason: this.abortReason() }
      const result = outcome.value
      if (result.text.length > MAX_OUTPUT_CHARS) return { ok: false, reason: 'response_too_large' }
      const parsed = parseJsonArray(result.text)
      if (!parsed) return { ok: false, reason: 'invalid_response' }
      return {
        ok: true,
        value: this.buildReview(parsed, input.value, info.id),
      }
    } catch (err) {
      if (ctrl.signal.aborted) return { ok: false, reason: this.abortReason() }
      return { ok: false, reason: 'request_failed', detail: errorDetail(err) }
    } finally {
      this.endRequest(ctrl)
    }
  }

  private buildReview(
    parsed: readonly unknown[],
    input: { text: string; sourceChars: number; sourceTruncated: boolean },
    providerId: string,
  ): AIQualityReview {
    const issues: AIQualityIssue[] = []
    let malformed = 0
    const issuesTruncated = parsed.length > MAX_ISSUES

    for (const entry of parsed.slice(0, MAX_ISSUES)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { malformed++; continue }
      const obj = entry as Record<string, unknown>
      const message = textOf(obj.message).trim()
      const severity = obj.severity
      if (!message || (severity !== 'error' && severity !== 'warning' && severity !== 'info')) {
        malformed++
        continue
      }
      const quoteRaw = textOf(obj.quote).trim()
      const quote = quoteRaw.length > MAX_QUOTE_CHARS ? quoteRaw.slice(0, MAX_QUOTE_CHARS) : quoteRaw
      const issue: AIQualityIssue = {
        severity,
        message: message.length > MAX_MESSAGE_CHARS ? message.slice(0, MAX_MESSAGE_CHARS) : message,
        anchor: 'none',
      }
      if (quote) {
        issue.quote = quote
        const matches = this.editor.findAll(quote, { caseSensitive: true })
        if (matches.length === 1) {
          issue.anchor = 'exact'
          issue.paragraphPath = matches[0].paragraphPath
          issue.startOffset = matches[0].startOffset
        } else if (matches.length > 1) {
          issue.anchor = 'ambiguous'
        }
      }
      issues.push(issue)
    }

    return {
      providerId,
      issues,
      sourceChars: input.sourceChars,
      sourceTruncated: input.sourceTruncated,
      malformed,
      issuesTruncated,
      createdAt: Date.now(),
    }
  }

  // ---- 请求取消器 ----

  private beginRequest(external?: AbortSignal, timeoutMs?: number): AbortController {
    this.cancel()
    const ctrl = new AbortController()
    this.active = ctrl
    this.activeTimedOut = false

    let detach = (): void => { /* no-op */ }
    if (external) {
      if (external.aborted) {
        ctrl.abort()
      } else {
        const onAbort = (): void => ctrl.abort()
        external.addEventListener('abort', onAbort, { once: true })
        detach = () => external.removeEventListener('abort', onAbort)
      }
    }

    if (timeoutMs !== undefined && timeoutMs > 0) {
      const timer = setTimeout(() => {
        this.activeTimedOut = true
        ctrl.abort()
      }, timeoutMs)
      const prior = detach
      detach = () => { clearTimeout(timer); prior() }
    }

    this.activeCleanup = { ctrl, detach }
    return ctrl
  }

  private abortReason(): 'timeout' | 'aborted' {
    return this.activeTimedOut ? 'timeout' : 'aborted'
  }

  private endRequest(ctrl: AbortController): void {
    if (this.activeCleanup?.ctrl === ctrl) {
      this.activeCleanup.detach()
      this.activeCleanup = null
    }
    if (this.active === ctrl) this.active = null
  }
}
