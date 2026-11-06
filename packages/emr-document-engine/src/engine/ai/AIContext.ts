// Copyright (c) 2026 陈庄旺.
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// SPDX-License-Identifier: MPL-2.0

// ================================================================
// AIContext — AI 请求的**只读上下文投影** (契约 §12.15)
//
// 本模块回答三个问题, 全部经既有事实源:
//   1. 当前选区/光标捕获的是什么文本? (W3 selectionSpine + paragraphTextInRange)
//   2. 这段文本能不能安全地被整体替换? (同容器 / 纯文本 / 不跨块)
//   3. 文档正文与可绑定字段清单长什么样? (§12.10 投影 + W3 正文顺序)
//
// 不得自己遍历 doc.body.children (DocumentWalkGate)。逻辑流一律走
// bodyParagraphSpine / selectionSpine / collectSelectionSegments。
//
// 脱敏 (ElementMeta.privacy.enabled) 的控件值**默认不进入**任何发送文本:
// 字段清单里剔除, 正文投影里用模板占位符代替。这是医疗数据的默认不出域,
// 不是可选项。
// ================================================================

import type { Editor } from '../Editor'
import type { DocumentTree } from '../document/core/DocumentModel'
import { NodeType } from '../document/core/DocumentModel'
import type { NodePool } from '../document/core/NodePool'
import {
  bodyParagraphSpine,
  collectSelectionSegments,
  paragraphTextInRange,
  paragraphTextLength,
  selectionSpine,
  type SelectionSegment,
} from '../document/selection/SelectionCollector'
import { resolveParagraphRegion } from '../state/CaretScope'
import { smartTextDisplayValue } from '../document/factory/ElementFormatter'
import type {
  AIExcludedField,
  AIExclusionReason,
  AIExtractOptions,
  AIFieldSpec,
  AIResult,
  AITextAction,
  AITextRange,
  AITextRegion,
  AITextRunOptions,
} from './AITypes'

/** 正文默认发送上限 (字符) —— 不是 token 的精确换算, 只是防失控的硬边界 */
const DEFAULT_MAX_SOURCE_CHARS = 12000
/** 文本动作的源文本上限: 超过就拒绝, 不静默截断要替换的内容 */
const DEFAULT_MAX_TEXT_CHARS = 20000
/** 上下文前后各保留的上限 (字符) */
const CONTEXT_CHARS = 600

export interface AITextCapture {
  range: AITextRange
  /** 将要替换/续写的源文本 (insertOnly 时为空串) */
  sourceText: string
  /** 选区前的上下文 (最多 CONTEXT_CHARS, 已脱敏) */
  before: string
  /** 选区后的上下文 (最多 CONTEXT_CHARS, 已脱敏) */
  after: string
  insertOnly: boolean
  region: AITextRegion
}

export interface AIExtractionInput {
  specs: AIFieldSpec[]
  /** 正文纯文本 (脱敏字段用占位符代替, 已删除的修订文字不发送) */
  text: string
  sourceChars: number
  sourceTruncated: boolean
  ambiguousKeys: string[]
  /** 未参与抽取的字段 (脱敏/只读/公式/撞键/非正文) */
  excluded: AIExcludedField[]
  /** 是否允许覆盖已填字段 —— 由调用方选项透传, 决定 proposal 是 ready 还是 skipped */
  overwriteFilled: boolean
  /** 是否获准包含脱敏字段 —— 应用时再次核对 */
  includeMasked: boolean
}

export interface AIReviewInput {
  text: string
  sourceChars: number
  sourceTruncated: boolean
}

// ---- 基础读取 ----

/** 段落精确文本 (文本节点计 length, 非文本内联不产出字符) */
export function exactParagraphText(pool: NodePool, paraId: string): string {
  return paragraphTextInRange(pool, paraId, 0, Number.MAX_SAFE_INTEGER)
}

/** 节点 id → 发送用显示文本 (枚举值映射为显示名; 脱敏值替换为占位符) */
function buildDisplayMap(editor: Editor, includeMasked = false): Map<string, string> {
  const map = new Map<string, string>()
  for (const item of editor.getBoundValues().items) {
    map.set(item.nodeId, item.masked && !includeMasked ? item.placeholder : item.display)
  }
  return map
}

/**
 * 段落显示文本 —— 只用于**发给模型的上下文**, 不用于偏移计算。
 *
 * 文本节点原样 (但跳过 `revision.type='delete'` 的待删文字: 医生已经删除、
 * 只是还没接受修订的内容不应外发); smarttext 用显示值 (脱敏用占位符);
 * 域用 cachedValue。非文本无字符。
 */
function displayParagraphText(
  pool: NodePool,
  paraId: string,
  displayOf: ReadonlyMap<string, string>,
): string {
  const para = pool.nodes.get(paraId) as { children?: readonly string[] } | undefined
  if (!para?.children) return ''
  let out = ''
  for (const childId of para.children) {
    const node = pool.nodes.get(childId) as
      | { type?: string; text?: string; value?: never; cachedValue?: string; revision?: { type?: string } }
      | undefined
    if (!node) continue
    if (node.type === NodeType.TEXT) {
      if (node.revision?.type === 'delete') continue
      out += node.text ?? ''
    } else if (node.type === NodeType.SMART_TEXT) {
      out += displayOf.get(childId) ?? smartTextDisplayValue(node as { text: string; value?: never })
    } else if (node.type === NodeType.FIELD) out += node.cachedValue ?? ''
  }
  return out
}

/**
 * 段落区间文本 —— 只用于**上下文**, 跳过待删修订文字。
 *
 * 偏移口径仍与 `paragraphTextInRange` 一致 (待删文字占长度, 但字符不输出),
 * 这样上下文不会因为跳过而错位到相邻段落。
 */
function paragraphRangeTextSkippingDeleted(
  pool: NodePool, paraId: string, start: number, end: number,
): string {
  if (end <= start) return ''
  const para = pool.nodes.get(paraId) as { children?: readonly string[] } | undefined
  if (!para?.children) return ''
  let offset = 0
  let out = ''
  for (const childId of para.children) {
    const node = pool.nodes.get(childId) as
      | { type?: string; text?: string; revision?: { type?: string } }
      | undefined
    const isText = node?.type === NodeType.TEXT
    const text = isText ? (node?.text ?? '') : ''
    const len = isText ? text.length : 1
    const nodeStart = offset
    const nodeEnd = offset + len
    offset = nodeEnd
    if (!isText || node?.revision?.type === 'delete') continue
    if (nodeEnd <= start || nodeStart >= end) continue
    out += text.slice(Math.max(0, start - nodeStart), Math.min(len, end - nodeStart))
  }
  return out
}

/** 段落所在区域 —— 供外发前披露 (正文 / 页眉 / 页脚 / 单元格) */
function regionOf(paraId: string, doc: DocumentTree, pool: NodePool): AITextRegion {
  const region = resolveParagraphRegion(paraId, doc, pool)
  if (!region) return 'body'
  if (region.type === 'header') return 'header'
  if (region.type === 'footer') return 'footer'
  if (region.type === 'cell') return 'cell'
  return 'body'
}

/**
 * 范围内是否含有非文本内联节点 (控件/图片/域等)。
 *
 * 区间是 [start, end) 的半开区间; 点插入 (start === end) 不触发。
 * 这些节点在文本偏移里只占 1 个单位却不产出字符 —— 若允许整体替换,
 * 就会在"改写一段文字"时把控件一起删掉。宁拒绝, 不静默删数据。
 */
function rangeTouchesNonText(
  pool: NodePool, paraId: string, start: number, end: number,
): boolean {
  if (end <= start) return false
  const para = pool.nodes.get(paraId) as { children?: readonly string[] } | undefined
  if (!para?.children) return false
  let offset = 0
  for (const childId of para.children) {
    const node = pool.nodes.get(childId) as { type?: string; text?: string } | undefined
    const isText = node?.type === NodeType.TEXT
    const len = isText ? (node?.text ?? '').length : 1
    const nodeStart = offset
    const nodeEnd = offset + len
    offset = nodeEnd
    if (!isText && nodeStart < end && nodeEnd > start) return true
  }
  return false
}

/** 范围内是否含待删修订文字 (`revision.type === 'delete'`) */
function rangeTouchesRevisionDelete(
  pool: NodePool, paraId: string, start: number, end: number,
): boolean {
  if (end <= start) return false
  const para = pool.nodes.get(paraId) as { children?: readonly string[] } | undefined
  if (!para?.children) return false
  let offset = 0
  for (const childId of para.children) {
    const node = pool.nodes.get(childId) as
      | { type?: string; text?: string; revision?: { type?: string } }
      | undefined
    const isText = node?.type === NodeType.TEXT
    const len = isText ? (node?.text ?? '').length : 1
    const nodeStart = offset
    const nodeEnd = offset + len
    offset = nodeEnd
    if (isText && node?.revision?.type === 'delete' && nodeStart < end && nodeEnd > start) return true
  }
  return false
}

/** 区域身份键 —— 同一容器才允许整体替换 */
function regionKey(
  paraId: string, doc: DocumentTree, pool: NodePool,
): string | null {
  const region = resolveParagraphRegion(paraId, doc, pool)
  if (!region) return null
  if (region.type === 'body') return 'body'
  if (region.type === 'section') return `section:${region.containerId}`
  if (region.type === 'cell') return `cell:${region.containerId}`
  return `${region.type}:${region.variant}`
}

/**
 * 选区是否跨过非段落块 (表格 / 分节符 / 图片块)。
 *
 * 只对**同一容器内**的多段替换做这一步: 删段 + 并段只处理段落, 中间夹着
 * 表格或分节符时"整体替换"会留下半截结构。单段选区不受影响。
 */
function crossesNonParagraphBlock(
  firstParaId: string, lastParaId: string, doc: DocumentTree, pool: NodePool,
): boolean {
  const first = resolveParagraphRegion(firstParaId, doc, pool)
  const last = resolveParagraphRegion(lastParaId, doc, pool)
  if (!first || !last) return true
  if (first.siblings !== last.siblings) return true
  const lo = Math.min(first.index, last.index)
  const hi = Math.max(first.index, last.index)
  for (let i = lo; i <= hi; i++) {
    const id = first.siblings[i]
    const node = pool.nodes.get(id) as { type?: string } | undefined
    if (node?.type !== NodeType.PARAGRAPH) return true
  }
  return false
}

function tail(text: string, n: number): string {
  return text.length > n ? text.slice(text.length - n) : text
}

function head(text: string, n: number): string {
  return text.length > n ? text.slice(0, n) : text
}

/** 段落前/后的上下文 (只看同一 spine 内相邻的 2 段) */
function paragraphNeighborContext(
  spine: readonly string[], paraId: string, pool: NodePool, displayOf: ReadonlyMap<string, string>,
): { before: string; after: string } {
  const idx = spine.indexOf(paraId)
  if (idx < 0) return { before: '', after: '' }
  const beforeParts = spine.slice(Math.max(0, idx - 2), idx)
    .map((id) => displayParagraphText(pool, id, displayOf))
  const afterParts = spine.slice(idx + 1, idx + 3)
    .map((id) => displayParagraphText(pool, id, displayOf))
  return {
    before: tail(beforeParts.join('\n'), CONTEXT_CHARS),
    after: head(afterParts.join('\n'), CONTEXT_CHARS),
  }
}

/** 从编辑器读当前模式 —— 文本写入的权限判据与 KeyboardHandler 同源 */
function modeOf(editor: Editor): string {
  return editor.getStore().state.runtime.view.mode
}

function textWritable(editor: Editor): boolean {
  return modeOf(editor) === 'edit'
}

function fieldsWritable(editor: Editor): boolean {
  const mode = modeOf(editor)
  return mode === 'edit' || mode === 'form'
}

// ---- 文本动作捕获 ----

/**
 * 捕获文本动作的源范围与上下文。
 *
 * 规则 (契约 §12.15):
 *   - 文本动作只在 edit 模式;
 *   - 选区必须同容器、纯文本、不跨非段落块;
 *   - 无选区时: continue 在光标处插入, 其余动作作用于整段;
 *   - 源文本超过上限 → unsupported_selection (不截断要替换的内容)。
 */
export function captureTextContext(
  editor: Editor,
  action: AITextAction,
  opts?: AITextRunOptions,
): AIResult<AITextCapture> {
  if (!textWritable(editor)) return { ok: false, reason: 'mode_not_editable' }
  // Ctrl+A 全文选择 / 整表选择不是"一段可以整体改写的文字": 前者会把整份病历
  // 替换成一段摘要, 后者会删表。显式拒绝, 让用户先收窄选区。
  if (editor.isDocumentSelected() || editor.getWholeTableSelection()) {
    return { ok: false, reason: 'unsupported_selection', detail: 'document_selected' }
  }

  const doc = editor.getDocument()
  const pool = editor.getPool()
  const runtime = editor.getStore().state.runtime
  const displayOf = buildDisplayMap(editor)
  const style = editor.getTextStyle() ?? undefined
  const maxSource = opts?.maxSourceChars ?? DEFAULT_MAX_TEXT_CHARS

  const selection = runtime.selection
  const cursor = runtime.cursor

  // 选区只有在非块级、且能切出非空片段时才算数
  let selectionSegments: SelectionSegment[] | null = null
  let selectionSpineIds: string[] | null = null
  if (selection.active && selection.granularity === 'character') {
    const aId = selection.anchor.paragraphPath[selection.anchor.paragraphPath.length - 1]
    const fId = selection.focus.paragraphPath[selection.focus.paragraphPath.length - 1]
    const spineInfo = selectionSpine(doc, pool, aId, fId)
    if (spineInfo) {
      const segments = collectSelectionSegments(
        spineInfo.spine, aId, selection.anchor.offset, fId, selection.focus.offset,
      )
      const nonEmpty = segments.filter((s) => s.end > s.start)
      if (nonEmpty.length > 0) {
        selectionSegments = nonEmpty
        selectionSpineIds = spineInfo.spine
      }
    }
  }

  // ---- 有选区: 同容器 + 纯文本 + 不跨块 ----
  if (selectionSegments && selectionSpineIds) {
    const firstParaId = selectionSegments[0].paraId
    const lastParaId = selectionSegments[selectionSegments.length - 1].paraId
    const key = regionKey(firstParaId, doc, pool)
    if (!key) return { ok: false, reason: 'unsupported_selection', detail: 'unknown_region' }
    for (const seg of selectionSegments) {
      if (regionKey(seg.paraId, doc, pool) !== key) {
        return { ok: false, reason: 'unsupported_selection', detail: 'cross_container' }
      }
    }
    if (selectionSegments.length > 1 && crossesNonParagraphBlock(firstParaId, lastParaId, doc, pool)) {
      return { ok: false, reason: 'unsupported_selection', detail: 'cross_block' }
    }

    let original = ''
    for (const seg of selectionSegments) {
      // 偏移口径是 paragraphTextLength (非文本内联计 1), 不是纯文本长度 ——
      // 用后者会把选区端点截在控件之前, 从而"看不见"控件 (§31.4)。
      const len = paragraphTextLength(pool, seg.paraId)
      const start = Math.min(seg.start, len)
      const end = Math.min(seg.end, len)
      if (rangeTouchesNonText(pool, seg.paraId, start, end)) {
        return { ok: false, reason: 'unsupported_selection', detail: 'contains_non_text' }
      }
      // 医生已删除、但还没接受修订的文字不外发, 也不作为"待改写"的源
      if (rangeTouchesRevisionDelete(pool, seg.paraId, start, end)) {
        return { ok: false, reason: 'unsupported_selection', detail: 'contains_revision_delete' }
      }
      original += paragraphTextInRange(pool, seg.paraId, start, end)
      if (seg !== selectionSegments[selectionSegments.length - 1]) original += '\n'
    }
    if (original.length === 0) return { ok: false, reason: 'empty_source' }
    if (original.length > maxSource) {
      return { ok: false, reason: 'unsupported_selection', detail: 'source_too_large' }
    }

    const firstIdx = selectionSpineIds.indexOf(firstParaId)
    const lastIdx = selectionSpineIds.indexOf(lastParaId)
    const firstSeg = selectionSegments[0]
    const lastSeg = selectionSegments[selectionSegments.length - 1]
    const firstLen = paragraphTextLength(pool, firstParaId)
    const lastLen = paragraphTextLength(pool, lastParaId)
    const beforeNeighbors = firstIdx >= 0
      ? selectionSpineIds.slice(Math.max(0, firstIdx - 2), firstIdx)
        .map((id) => displayParagraphText(pool, id, displayOf)).join('\n')
      : ''
    const afterNeighbors = lastIdx >= 0
      ? selectionSpineIds.slice(lastIdx + 1, lastIdx + 3)
        .map((id) => displayParagraphText(pool, id, displayOf)).join('\n')
      : ''
    const beforeInline = firstLen > 0
      ? paragraphRangeTextSkippingDeleted(pool, firstParaId, 0, Math.min(firstSeg.start, firstLen))
      : ''
    const afterInline = lastLen > 0
      ? paragraphRangeTextSkippingDeleted(pool, lastParaId, Math.min(lastSeg.end, lastLen), lastLen)
      : ''

    return {
      ok: true,
      value: {
        range: {
          documentId: doc.id,
          anchor: { paragraphPath: selection.anchor.paragraphPath, offset: selection.anchor.offset },
          focus: { paragraphPath: selection.focus.paragraphPath, offset: selection.focus.offset },
          original,
          paragraphText: exactParagraphText(pool, firstParaId),
          structureVersion: pool.structureVersion,
          ...(style ? { style } : {}),
        },
        sourceText: original,
        before: tail(`${beforeNeighbors}\n${beforeInline}`.trim(), CONTEXT_CHARS),
        after: head(`${afterInline}\n${afterNeighbors}`.trim(), CONTEXT_CHARS),
        insertOnly: false,
        region: regionOf(firstParaId, doc, pool),
      },
    }
  }

  // ---- 无选区 ----
  if (cursor.paragraphPath.length === 0) return { ok: false, reason: 'no_document' }
  const paraId = cursor.paragraphPath[cursor.paragraphPath.length - 1]
  const paraText = exactParagraphText(pool, paraId)
  const neighbors = paragraphNeighborContext(
    bodyParagraphSpine(doc, pool), paraId, pool, displayOf,
  )

  if (action === 'continue') {
    const paraOffsetLength = paragraphTextLength(pool, paraId)
    const offset = Math.max(0, Math.min(cursor.offset, paraOffsetLength))
    const beforeInline = tail(paragraphRangeTextSkippingDeleted(pool, paraId, 0, offset), CONTEXT_CHARS)
    const afterInline = head(paragraphRangeTextSkippingDeleted(pool, paraId, offset, paraOffsetLength), CONTEXT_CHARS)
    return {
      ok: true,
      value: {
        range: {
          documentId: doc.id,
          anchor: { paragraphPath: cursor.paragraphPath, offset },
          focus: { paragraphPath: cursor.paragraphPath, offset },
          original: '',
          paragraphText: paraText,
          structureVersion: pool.structureVersion,
          ...(style ? { style } : {}),
        },
        sourceText: '',
        before: tail(`${neighbors.before}\n${beforeInline}`.trim(), CONTEXT_CHARS),
        after: head(`${afterInline}\n${neighbors.after}`.trim(), CONTEXT_CHARS),
        insertOnly: true,
        region: regionOf(paraId, doc, pool),
      },
    }
  }

  // 其余动作在无选区时作用于整段
  if (paraText.length === 0) return { ok: false, reason: 'empty_source' }
  const paraOffsetLength = paragraphTextLength(pool, paraId)
  if (rangeTouchesNonText(pool, paraId, 0, paraOffsetLength)) {
    return { ok: false, reason: 'unsupported_selection', detail: 'contains_non_text' }
  }
  if (rangeTouchesRevisionDelete(pool, paraId, 0, paraOffsetLength)) {
    return { ok: false, reason: 'unsupported_selection', detail: 'contains_revision_delete' }
  }
  if (paraText.length > maxSource) {
    return { ok: false, reason: 'unsupported_selection', detail: 'source_too_large' }
  }
  return {
    ok: true,
    value: {
      range: {
        documentId: doc.id,
        anchor: { paragraphPath: cursor.paragraphPath, offset: 0 },
        focus: { paragraphPath: cursor.paragraphPath, offset: paraOffsetLength },
        original: paraText,
        paragraphText: paraText,
        structureVersion: pool.structureVersion,
        ...(style ? { style } : {}),
      },
      sourceText: paraText,
      before: neighbors.before,
      after: neighbors.after,
      insertOnly: false,
      region: regionOf(paraId, doc, pool),
    },
  }
}

// ---- 应用前的再校验 (stale guard) ----

/**
 * 应用文本建议前重新核对捕获现场。
 *
 * 三件事必须同时成立, 否则 stale_range:
 *   1. 选区仍能沿 W3 切出非空片段 (段落没被删/移出容器);
 *   2. 当前范围的精确文本与捕获时逐字相同 (用户没改过要替换的内容);
 *   3. 范围仍满足同容器/纯文本/不跨块 (期间插入控件也属于"现场变了")。
 *
 * 返回的 segments 供调用方按同一口径执行 DeleteRange (避免第二套区间计算)。
 */
export function revalidateTextRange(
  editor: Editor,
  range: AITextRange,
): AIResult<{ segments: SelectionSegment[] }> {
  const doc = editor.getDocument()
  const pool = editor.getPool()
  const aId = range.anchor.paragraphPath[range.anchor.paragraphPath.length - 1]
  const fId = range.focus.paragraphPath[range.focus.paragraphPath.length - 1]
  if (!aId || !fId) return { ok: false, reason: 'stale_range' }

  const spineInfo = selectionSpine(doc, pool, aId, fId)
  if (!spineInfo) return { ok: false, reason: 'stale_range' }
  const segments = collectSelectionSegments(
    spineInfo.spine, aId, range.anchor.offset, fId, range.focus.offset,
  ).filter((s) => s.end > s.start)
  if (segments.length === 0) return { ok: false, reason: 'stale_range' }

  const firstParaId = segments[0].paraId
  const lastParaId = segments[segments.length - 1].paraId
  const key = regionKey(firstParaId, doc, pool)
  if (!key) return { ok: false, reason: 'stale_range' }
  for (const seg of segments) {
    if (regionKey(seg.paraId, doc, pool) !== key) return { ok: false, reason: 'stale_range' }
  }
  if (segments.length > 1 && crossesNonParagraphBlock(firstParaId, lastParaId, doc, pool)) {
    return { ok: false, reason: 'stale_range' }
  }

  let current = ''
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    const len = paragraphTextLength(pool, seg.paraId)
    const start = Math.min(seg.start, len)
    const end = Math.min(seg.end, len)
    if (rangeTouchesNonText(pool, seg.paraId, start, end)) {
      return { ok: false, reason: 'stale_range' }
    }
    current += paragraphTextInRange(pool, seg.paraId, start, end)
    if (i < segments.length - 1) current += '\n'
  }
  if (current !== range.original) return { ok: false, reason: 'stale_range' }

  return { ok: true, value: { segments } }
}

// ---- 抽取 / 审阅上下文 ----
/** 正文全文 (W3 阅读顺序, 含表格 cell; 脱敏值用占位符, 除非显式包含) */
export function buildBodyText(editor: Editor, includeMasked = false): string {
  const doc = editor.getDocument()
  const pool = editor.getPool()
  const displayOf = buildDisplayMap(editor, includeMasked)
  return bodyParagraphSpine(doc, pool)
    .map((id) => displayParagraphText(pool, id, displayOf))
    .join('\n')
}

/**
 * 字段抽取输入。
 *
 * 只收正文 (body) 的可绑定控件: 页眉/页脚常含姓名、住院号等标识信息,
 * 不属于"从正文叙事里抽取结构化字段"的范围。脱敏字段默认整条剔除,
 * 正文投影同时用占位符替换其值 —— 两处都不出去。
 */
export function buildExtractionInput(
  editor: Editor,
  opts?: AIExtractOptions,
): AIResult<AIExtractionInput> {
  if (!fieldsWritable(editor)) return { ok: false, reason: 'mode_not_editable' }

  const includeMasked = opts?.includeMasked === true
  const projection = editor.getBoundValues()
  const byKey = new Map<string, number>()
  for (const item of projection.items) {
    if (item.key === '') continue
    byKey.set(item.key, (byKey.get(item.key) ?? 0) + 1)
  }
  const ambiguousKeys = projection.duplicates
    .map((d) => d.key)
    .filter((key) => key !== '')

  const specs: AIFieldSpec[] = []
  const excluded: AIExcludedField[] = []
  const skip = (item: { key: string; name: string }, reason: AIExclusionReason): void => {
    excluded.push({ key: item.key, name: item.name, reason })
  }

  for (const item of projection.items) {
    if (!item.key) { skip(item, 'empty_key'); continue }
    if (item.region !== 'body') { skip(item, 'not_body'); continue }

    const element = editor.getElement(item.nodeId)
    const definition = editor.getControlDefinition(item.nodeId)

    // 有效写权限 = ElementMeta.readonly || TemplateDefinition.editable===false
    // (validateControlValue 层 B 的同一判据; 这里提前排除, 免得预览显示 ready
    //  却在应用时才被拒)
    if (item.readonly) { skip(item, 'readonly'); continue }
    if (definition?.editable === false) { skip(item, 'not_editable'); continue }
    if (item.masked && !includeMasked) { skip(item, 'masked'); continue }
    // 公式派生的控件不落值 (§12.12.1): 写入会成为第二个事实源, 并让 §12.11
    // 的必填闸门误判"已填"
    if (definition?.formula) { skip(item, 'formula'); continue }
    if ((byKey.get(item.key) ?? 0) > 1) { skip(item, 'duplicate'); continue }

    const format = element?.format
    specs.push({
      key: item.key,
      name: item.name,
      placeholder: item.placeholder,
      required: item.required,
      masked: item.masked,
      ...(definition?.controlType ? { controlType: definition.controlType } : {}),
      ...(format?.dataType ? { dataType: format.dataType } : {}),
      ...(format?.enums?.multiple === true ? { multiple: true } : {}),
      ...(format?.minLength !== undefined ? { minLength: format.minLength } : {}),
      ...(format?.maxLength !== undefined ? { maxLength: format.maxLength } : {}),
      ...(format?.scale !== undefined ? { scale: format.scale } : {}),
      ...(item.enumOptions ? { options: item.enumOptions } : {}),
      ...(item.value !== undefined ? { current: item.value } : {}),
      filled: item.filled,
    })
  }

  const fullText = buildBodyText(editor, includeMasked)
  if (specs.length > 0 && fullText.trim().length === 0) {
    return { ok: false, reason: 'empty_source' }
  }
  const max = opts?.maxSourceChars ?? DEFAULT_MAX_SOURCE_CHARS
  const truncated = fullText.length > max
  const text = truncated ? fullText.slice(0, max) : fullText

  return {
    ok: true,
    value: {
      specs,
      text,
      sourceChars: text.length,
      sourceTruncated: truncated,
      ambiguousKeys,
      excluded,
      overwriteFilled: opts?.overwriteFilled === true,
      includeMasked,
    },
  }
}

/** 语义审阅输入 (只读; 任意模式都可跑) */
export function buildReviewInput(
  editor: Editor,
  opts?: { maxSourceChars?: number },
): AIResult<AIReviewInput> {
  if (editor.getStore().state.document === null) return { ok: false, reason: 'no_document' }
  const fullText = buildBodyText(editor)
  if (fullText.trim().length === 0) return { ok: false, reason: 'empty_source' }
  const max = opts?.maxSourceChars ?? DEFAULT_MAX_SOURCE_CHARS
  const truncated = fullText.length > max
  const text = truncated ? fullText.slice(0, max) : fullText
  return {
    ok: true,
    value: { text, sourceChars: text.length, sourceTruncated: truncated },
  }
}
