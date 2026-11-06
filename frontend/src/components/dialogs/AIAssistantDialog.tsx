// Copyright (c) 2026 陈庄旺.
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// SPDX-License-Identifier: MPL-2.0

// ============================================================
// AIAssistantDialog — AI 辅助对话框 (契约 §12.15)
//
// 职责只有呈现与用户决策:
//   - 文本动作: 展示将发送的源文本 → 流式生成 → 可编辑预览 → 应用(一次撤销);
//   - 字段抽取: 展示字段/当前值/建议值/校验状态 → 勾选应用(既有批量写入);
//   - 语义质控: 展示只读建议, 可点击定位, 不写文档。
//
// 所有写入都调 Editor 的 AI 门面, 本组件不碰 NodePool、不拼命令、不做校验
// (校验在引擎, 避免第二套规则)。脱敏字段在引擎侧默认就不发送。
// ============================================================

import { useCallback, useEffect, useMemo, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  X, Sparkles, Wand2, PenLine, Expand, Shrink, ArrowRight, AlignLeft,
  ListChecks, ShieldCheck, Loader2, Copy, AlertTriangle, Pencil,
} from 'lucide-react'
import type {
  AIAction,
  AIErrorReason,
  AIExcludedField,
  AIFieldExtraction,
  AIFieldOverrides,
  AIFieldProposal,
  AIProviderInfo,
  AIQualityIssue,
  AIQualityReview,
  AIResult,
  AITextAction,
  AITextPreview,
  AITextRegion,
  AITextRunOptions,
  AITextSuggestion,
  LocaleMessages,
} from '@emrde/document-engine'
import { useEditor, useEditorReady, useEditorStoreSnapshot } from '@/components/editor/EditorProvider'
import { useTranslation } from '@/i18n/useTranslation'
import { hasAIConsent, grantAIConsent } from '@/platform/ai/consent'
import { readAIKey, storeAIKey, clearAIKey } from '@/platform/ai/sessionKey'
import { readAIProviderConfig } from '@/platform/ai'

interface AIAssistantDialogProps {
  open: boolean
  onClose: () => void
  initialAction: AIAction
  /** 文本建议已应用 (页面可刷新自身投影) */
  onApplied?: () => void
  /** 定位审阅引文: 由页面复用 revealLocation (含滚动与聚焦) */
  onLocate?: (paragraphPath: string[], offset: number) => void
}

const TEXT_ACTIONS: readonly AITextAction[] = [
  'polish', 'rewrite', 'expand', 'shorten', 'continue', 'summarize', 'custom',
]

interface ActionMeta {
  action: AIAction
  labelKey: keyof LocaleMessages
  icon: React.ReactNode
}

const ACTIONS: readonly ActionMeta[] = [
  { action: 'polish', labelKey: 'ai.action.polish', icon: <Wand2 size={14} /> },
  { action: 'rewrite', labelKey: 'ai.action.rewrite', icon: <PenLine size={14} /> },
  { action: 'expand', labelKey: 'ai.action.expand', icon: <Expand size={14} /> },
  { action: 'shorten', labelKey: 'ai.action.shorten', icon: <Shrink size={14} /> },
  { action: 'continue', labelKey: 'ai.action.continue', icon: <ArrowRight size={14} /> },
  { action: 'summarize', labelKey: 'ai.action.summarize', icon: <AlignLeft size={14} /> },
  { action: 'custom', labelKey: 'ai.action.custom', icon: <Pencil size={14} /> },
  { action: 'extract', labelKey: 'ai.action.extract', icon: <ListChecks size={14} /> },
  { action: 'review', labelKey: 'ai.action.review', icon: <ShieldCheck size={14} /> },
]

function isTextAction(action: AIAction): action is AITextAction {
  return (TEXT_ACTIONS as readonly string[]).includes(action)
}

const ERROR_KEYS: Record<AIErrorReason, keyof LocaleMessages> = {
  provider_missing: 'ai.error.provider_missing',
  provider_unavailable: 'ai.error.provider_unavailable',
  capability_unsupported: 'ai.error.capability_unsupported',
  mode_not_editable: 'ai.error.mode_not_editable',
  no_document: 'ai.error.no_document',
  empty_source: 'ai.error.empty_source',
  unsupported_selection: 'ai.error.unsupported_selection',
  no_fields: 'ai.error.no_fields',
  request_failed: 'ai.error.request_failed',
  invalid_response: 'ai.error.invalid_response',
  invalid_instruction: 'ai.error.invalid_instruction',
  response_too_large: 'ai.error.response_too_large',
  aborted: 'ai.error.aborted',
  timeout: 'ai.error.timeout',
  stale_range: 'ai.error.stale_range',
  already_applied: 'ai.error.already_applied',
  apply_failed: 'ai.error.apply_failed',
}

const DETAIL_KEYS: Record<string, keyof LocaleMessages> = {
  cross_container: 'ai.error.detail.cross_container',
  cross_block: 'ai.error.detail.cross_block',
  contains_non_text: 'ai.error.detail.contains_non_text',
  source_too_large: 'ai.error.detail.source_too_large',
  unknown_region: 'ai.error.detail.unknown_region',
  document_selected: 'ai.error.detail.document_selected',
  contains_revision_delete: 'ai.error.detail.contains_revision_delete',
}

const REGION_KEYS: Record<AITextRegion, keyof LocaleMessages> = {
  body: 'ai.region.body',
  header: 'ai.region.header',
  footer: 'ai.region.footer',
  cell: 'ai.region.cell',
}

const REASON_KEYS: Record<string, keyof LocaleMessages> = {
  write_locked: 'ai.extract.reason.write_locked',
  type_mismatch: 'ai.extract.reason.type_mismatch',
  enum_value_not_allowed: 'ai.extract.reason.enum_value_not_allowed',
  number_scale_exceeded: 'ai.extract.reason.number_scale_exceeded',
  string_length_out_of_range: 'ai.extract.reason.string_length_out_of_range',
  date_format_invalid: 'ai.extract.reason.date_format_invalid',
  datetime_format_invalid: 'ai.extract.reason.datetime_format_invalid',
  enum_name_ambiguous: 'ai.extract.reason.enum_name_ambiguous',
  too_long: 'ai.extract.reason.too_long',
  ambiguous_key: 'ai.extract.reason.ambiguous_key',
}

const EXCLUDE_KEYS: Record<AIExcludedField['reason'], keyof LocaleMessages> = {
  masked: 'ai.extract.excluded.reason.masked',
  readonly: 'ai.extract.excluded.reason.readonly',
  not_editable: 'ai.extract.excluded.reason.not_editable',
  formula: 'ai.extract.excluded.reason.formula',
  duplicate: 'ai.extract.excluded.reason.duplicate',
  empty_key: 'ai.extract.excluded.reason.empty_key',
  not_body: 'ai.extract.excluded.reason.not_body',
}

const ANCHOR_KEYS: Record<AIQualityIssue['anchor'], keyof LocaleMessages> = {
  exact: 'ai.review.anchor.exact',
  ambiguous: 'ai.review.anchor.ambiguous',
  none: 'ai.review.anchor.none',
}

const SEVERITY_KEYS: Record<AIQualityIssue['severity'], keyof LocaleMessages> = {
  error: 'ai.review.severity.error',
  warning: 'ai.review.severity.warning',
  info: 'ai.review.severity.info',
}

const PROPOSAL_KEYS: Record<AIFieldProposal['status'], keyof LocaleMessages> = {
  ready: 'ai.extract.status.ready',
  invalid: 'ai.extract.status.invalid',
  skipped_filled: 'ai.extract.status.skipped_filled',
  readonly: 'ai.extract.status.invalid',
  masked: 'ai.extract.status.invalid',
  empty: 'ai.extract.status.empty',
}

function displayValue(value: unknown): string {
  if (value === undefined || value === null) return '—'
  if (Array.isArray(value)) return value.length > 0 ? value.join('、') : '—'
  return String(value)
}

/** 轻量前后缀 diff: 足够看清"改了哪一段", 不引入第三方 diff 依赖。 */
function commonDiff(before: string, after: string): {
  prefix: string
  removed: string
  added: string
  suffix: string
} {
  const max = Math.min(before.length, after.length)
  let prefix = 0
  while (prefix < max && before[prefix] === after[prefix]) prefix++
  let suffix = 0
  while (
    suffix < max - prefix
    && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) suffix++
  return {
    prefix: before.slice(0, prefix),
    removed: before.slice(prefix, before.length - suffix),
    added: after.slice(prefix, after.length - suffix),
    suffix: before.slice(before.length - suffix),
  }
}

type ReviewFilter = 'all' | AIQualityIssue['severity']

function errorText(
  t: (key: keyof LocaleMessages, params?: Record<string, string | number>) => string,
  error: { reason: AIErrorReason; detail?: string },
): string {
  const base = t(ERROR_KEYS[error.reason])
  if (error.reason === 'unsupported_selection' && error.detail) {
    const detailKey = DETAIL_KEYS[error.detail]
    if (detailKey) return `${base} ${t(detailKey)}`
  }
  if (error.detail && (error.reason === 'request_failed' || error.reason === 'apply_failed')) {
    return `${base} ${error.detail}`
  }
  return base
}

export function AIAssistantDialog({ open, onClose, initialAction, onApplied, onLocate }: AIAssistantDialogProps) {
  const { t } = useTranslation()
  const editor = useEditor()
  const ready = useEditorReady()
  const selectionActive = useEditorStoreSnapshot((s) => s.runtime.selection.active)

  const [action, setAction] = useState<AIAction>(initialAction)
  /** 本次会话内已同意的 provider id —— 换端点/模型必须重新同意 */
  const [consentedId, setConsentedId] = useState<string | null>(null)
  const [remember, setRemember] = useState(true)
  const [phase, setPhase] = useState<'idle' | 'running'>('idle')
  const [output, setOutput] = useState('')
  const [suggestion, setSuggestion] = useState<AITextSuggestion | null>(null)
  const [extraction, setExtraction] = useState<AIFieldExtraction | null>(null)
  const [review, setReview] = useState<AIQualityReview | null>(null)
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set())
  /** 抽取预览里用户改写后的建议值 (key -> 原始输入) */
  const [proposalOverrides, setProposalOverrides] = useState<Record<string, string>>({})
  /** 审阅问题按严重度筛选 */
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>('all')
  const [customInstruction, setCustomInstruction] = useState('')
  const [onlyEmpty, setOnlyEmpty] = useState(true)
  const [includeMasked, setIncludeMasked] = useState(false)
  const [preview, setPreview] = useState<AIResult<AITextPreview> | null>(null)
  const [error, setError] = useState<{ reason: AIErrorReason; detail?: string } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [apiKeyDraft, setApiKeyDraft] = useState('')

  // 引擎超时略小于 Provider 超时, 让超时以引擎的 `timeout` 结算;
  // Provider 自己的计时器仍是不接引擎信号时的兜底。
  const engineTimeoutMs = useMemo(() => {
    const config = readAIProviderConfig()
    return config ? Math.max(1000, config.timeoutMs - 1000) : undefined
  }, [])

  // 每次渲染现读: Provider 变化/端点变化后对话框能立即反映; 不缓存 Provider 对象
  const providerInfo: AIProviderInfo | null = editor?.getAIProviderInfo() ?? null
  const availability = editor ? editor.getAIAvailability(action) : null

  const resetOutputs = useCallback(() => {
    setOutput('')
    setSuggestion(null)
    setExtraction(null)
    setReview(null)
    setSelectedKeys(new Set())
    setProposalOverrides({})
    setReviewFilter('all')
    setError(null)
    setNotice(null)
    setCopied(false)
  }, [])

  /** 抽取选项变化后旧结果不再对应当前请求; 清掉预览, 避免拿旧提案去应用。 */
  const invalidateExtraction = useCallback(() => {
    setExtraction(null)
    setProposalOverrides({})
    setSelectedKeys(new Set())
    setNotice(null)
    setError(null)
  }, [])

  // 打开 / 切换动作时重置; 关闭时取消在途请求
  useEffect(() => {
    if (!open) {
      editor?.cancelAI()
      setPhase('idle')
      return
    }
    setAction(initialAction)
    setApiKeyDraft(readAIKey())
    setCustomInstruction('')
    resetOutputs()
  }, [open, initialAction, editor, resetOutputs])

  // 动作切换时重置输出 (预览单独算)
  useEffect(() => {
    resetOutputs()
  }, [action, resetOutputs])

  // 文本动作的只读输入预览 —— 同一套 capture 规则, 不触网
  useEffect(() => {
    if (!open || !ready || !editor || !isTextAction(action)) {
      setPreview(null)
      return
    }
    setPreview(editor.previewAITextAction(action))
  }, [open, ready, editor, action])

  const needsConsent = providerInfo?.network === true
    && consentedId !== providerInfo.id
    && !hasAIConsent(providerInfo.id)
  const consentOk = !needsConsent

  const sourceLabel = useMemo(() => {
    if (action === 'extract' || action === 'review') return t('ai.source.document')
    if (preview?.ok) {
      return preview.value.insertOnly
        ? t('ai.source.cursor')
        : selectionActive ? t('ai.source.selection') : t('ai.source.paragraph')
    }
    return selectionActive ? t('ai.source.selection') : t('ai.source.paragraph')
  }, [action, preview, selectionActive, t])

  const sourceRegion = preview?.ok ? t(REGION_KEYS[preview.value.region]) : t('ai.region.body')

  const runLabel = action === 'review'
    ? t('ai.review.run')
    : isTextAction(action) ? t('ai.generate') : t('ai.generate')

  const acceptConsent = () => {
    if (providerInfo && remember) grantAIConsent(providerInfo.id)
    setConsentedId(providerInfo?.id ?? null)
  }

  const switchAction = (next: AIAction) => {
    if (phase === 'running') return
    editor?.cancelAI()
    setPhase('idle')
    setAction(next)
  }

  const run = async () => {
    if (!editor || phase === 'running') return
    const current = editor.getAIAvailability(action)
    if (!current.ok) {
      setError({ reason: current.reason ?? 'provider_unavailable' })
      return
    }
    if (action === 'custom' && customInstruction.trim().length === 0) {
      setError({ reason: 'invalid_instruction' })
      return
    }
    resetOutputs()
    setPhase('running')

    if (isTextAction(action)) {
      const opts: AITextRunOptions = {}
      if (action === 'custom') opts.instruction = customInstruction.trim()
      if (engineTimeoutMs !== undefined) opts.timeoutMs = engineTimeoutMs
      const result = await editor.streamAITextAction(action, (_delta, accumulated) => {
        setOutput(accumulated)
      }, Object.keys(opts).length > 0 ? opts : undefined)
      setPhase('idle')
      if (!result.ok) { setError(result); return }
      setSuggestion(result.value)
      setOutput(result.value.replacement)
      return
    }

    if (action === 'extract') {
      const result = await editor.extractAIFields({
        overwriteFilled: !onlyEmpty,
        includeMasked,
        ...(engineTimeoutMs !== undefined ? { timeoutMs: engineTimeoutMs } : {}),
      })
      setPhase('idle')
      if (!result.ok) { setError(result); return }
      setExtraction(result.value)
      setSelectedKeys(new Set(
        result.value.proposals.filter((p) => p.status === 'ready').map((p) => p.key),
      ))
      return
    }

    const result = await editor.reviewAIQuality(
      engineTimeoutMs !== undefined ? { timeoutMs: engineTimeoutMs } : undefined,
    )
    setPhase('idle')
    if (!result.ok) { setError(result); return }
    setReview(result.value)
    setReviewFilter('all')
  }

  const stop = () => {
    editor?.cancelAI()
    setPhase('idle')
  }

  const applyText = () => {
    if (!editor || !suggestion) return
    const result = editor.applyAITextSuggestion(suggestion, output)
    if (!result.ok) { setError(result); return }
    onApplied?.()
    onClose()
  }

  const applyFields = () => {
    if (!editor || !extraction) return
    const overrides: AIFieldOverrides = {}
    for (const p of extraction.proposals) {
      if (p.status !== 'ready' || !selectedKeys.has(p.key)) continue
      const edited = proposalOverrides[p.key]
      if (edited === undefined) continue
      overrides[p.key] = Array.isArray(p.proposed)
        ? edited.split(/[、,，]/).map((s) => s.trim()).filter(Boolean)
        : edited
    }
    const result = editor.applyAIFieldExtraction(extraction, [...selectedKeys], overrides)
    if (!result.ok) { setError(result); return }
    const applied = result.value.applied.length
    const rejected = result.value.rejected.length
      + result.value.ambiguous.length
      + result.value.unmatched.length
    const stale = result.value.staleKeys.length
    const parts = [t('ai.extract.applied', { n: applied })]
    if (rejected > 0) parts.push(t('ai.extract.rejected', { n: rejected }))
    if (stale > 0) parts.push(t('ai.extract.stale', { n: stale }))
    setNotice(parts.join(' '))
    setSelectedKeys(new Set())
    onApplied?.()
  }

  const copyOutput = () => {
    if (!output) return
    navigator.clipboard?.writeText(output).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }).catch(() => { /* 剪贴板不可用时静默 */ })
  }

  const revealIssue = (issue: AIQualityIssue) => {
    if (!issue.paragraphPath) return
    const offset = issue.startOffset ?? 0
    if (onLocate) {
      onLocate(issue.paragraphPath, offset)
    } else if (editor) {
      editor.collapseSelectionToPoint(issue.paragraphPath, offset)
      editor.focus()
    }
    onClose()
  }

  const toggleKey = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const readyKeys = useMemo(
    () => extraction?.proposals.filter((p) => p.status === 'ready').map((p) => p.key) ?? [],
    [extraction],
  )
  const allReadySelected = readyKeys.length > 0 && readyKeys.every((key) => selectedKeys.has(key))
  const toggleAllReady = () => {
    setSelectedKeys(allReadySelected ? new Set() : new Set(readyKeys))
  }

  const reviewCounts = useMemo(() => {
    const counts = { error: 0, warning: 0, info: 0 }
    if (review) for (const issue of review.issues) counts[issue.severity]++
    return counts
  }, [review])
  const filteredIssues = useMemo(() => {
    if (!review) return []
    return reviewFilter === 'all'
      ? review.issues
      : review.issues.filter((issue) => issue.severity === reviewFilter)
  }, [review, reviewFilter])

  const diff = useMemo(
    () => commonDiff(preview?.ok ? preview.value.sourceText : '', output),
    [preview, output],
  )

  const readySelected = extraction
    ? extraction.proposals.filter((p) => p.status === 'ready' && selectedKeys.has(p.key)).length
    : 0

  return (
    <Dialog.Root open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/30 z-50" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-50
                     w-[780px] max-w-[92vw] max-h-[84vh] bg-chrome rounded-lg shadow-xl border border-line
                     flex flex-col"
        >
          {/* Header */}
          <div className="flex items-center justify-between px-5 py-3 border-b border-line-subtle flex-shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <Sparkles size={16} className="text-blue-600" />
              <Dialog.Title className="text-sm font-medium text-chrome-ink-strong">
                {t('ai.title')}
              </Dialog.Title>
              {providerInfo && (
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-chrome-muted text-chrome-ink-muted truncate max-w-[320px]">
                  {providerInfo.label}
                </span>
              )}
            </div>
            <button onClick={onClose} aria-label={t('common.close')}
                    className="p-1 rounded hover:bg-chrome-muted text-chrome-ink-muted hover:text-chrome-ink-secondary">
              <X size={16} />
            </button>
          </div>

          {/* No provider */}
          {!providerInfo ? (
            <div className="px-6 py-10 text-center space-y-3">
              <div className="text-sm font-medium text-chrome-ink-strong">{t('ai.provider.missing')}</div>
              <p className="text-xs text-chrome-ink-muted leading-5 max-w-[480px] mx-auto">
                {t('ai.provider.missingHint')}
              </p>
            </div>
          ) : !consentOk ? (
            /* First-use consent */
            <div className="px-6 py-6 space-y-4">
              <div className="flex items-start gap-3">
                <AlertTriangle size={18} className="text-amber-500 mt-0.5 flex-shrink-0" />
                <div className="space-y-1">
                  <div className="text-sm font-medium text-chrome-ink-strong">{t('ai.consent.title')}</div>
                  <p className="text-xs text-chrome-ink-secondary leading-5">
                    {t('ai.consent.body', { source: sourceLabel, region: sourceRegion })}
                  </p>
                  {action === 'custom' && (
                    <p className="text-[11px] text-chrome-ink-muted">{t('ai.consent.custom')}</p>
                  )}
                  <p className="text-[11px] text-chrome-ink-muted">{providerInfo.label}</p>
                </div>
              </div>
              <label className="flex items-center gap-2 text-xs text-chrome-ink-secondary">
                <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                {t('ai.consent.remember')}
              </label>
              <div className="flex justify-end gap-2 pt-1">
                <button onClick={onClose}
                        className="px-3 py-1.5 text-xs rounded border border-line text-chrome-ink-secondary hover:bg-chrome-muted">
                  {t('ai.consent.cancel')}
                </button>
                <button onClick={acceptConsent}
                        className="px-3 py-1.5 text-xs rounded bg-blue-600 text-white hover:bg-blue-700">
                  {t('ai.consent.accept')}
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Action tabs */}
              <div className="flex flex-wrap gap-1 px-4 py-2 border-b border-line-subtle flex-shrink-0">
                {ACTIONS.map((item) => (
                  <button
                    key={item.action}
                    onClick={() => switchAction(item.action)}
                    disabled={phase === 'running'}
                    className={`flex items-center gap-1.5 px-2.5 py-1 text-xs rounded border transition-colors
                      ${action === item.action
                        ? 'bg-blue-50 border-blue-200 text-blue-700'
                        : 'border-transparent text-chrome-ink-secondary hover:bg-chrome-muted'}
                      ${phase === 'running' ? 'opacity-60 cursor-not-allowed' : ''}`}
                  >
                    {item.icon}
                    {t(item.labelKey)}
                  </button>
                ))}
              </div>

              {/* Body */}
              <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-4">
                {/* Service settings — endpoint disclosure + session-only key */}
                <div className="rounded-md border border-line-subtle">
                  <button
                    onClick={() => setSettingsOpen((v) => !v)}
                    className="w-full flex items-center justify-between px-3 py-2 text-[11px] text-chrome-ink-secondary hover:bg-chrome-subtle rounded-md"
                  >
                    <span>{t('ai.settings')}</span>
                    <span className="text-chrome-ink-muted">{settingsOpen ? '−' : '+'}</span>
                  </button>
                  {settingsOpen && (
                    <div className="px-3 pb-3 space-y-2 border-t border-line-subtle pt-2">
                      {providerInfo.endpoint && (
                        <div className="text-[11px] text-chrome-ink-muted break-all">
                          <span className="font-medium">{t('ai.settings.endpoint')}: </span>
                          {providerInfo.endpoint}
                        </div>
                      )}
                      <label className="block text-[11px] text-chrome-ink-secondary">
                        {t('ai.settings.key')}
                        <input
                          type="password"
                          value={apiKeyDraft}
                          onChange={(e) => {
                            setApiKeyDraft(e.target.value)
                            // 立即写入当前会话; Provider 每次请求现读
                            storeAIKey(e.target.value)
                          }}
                          placeholder={t('ai.settings.keyPlaceholder')}
                          className="mt-1 w-full text-xs px-2 py-1.5 border border-line rounded-md
                                     focus:outline-none focus:border-blue-400 focus:ring-1 focus:ring-blue-100"
                        />
                      </label>
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-[10px] text-chrome-ink-muted leading-4">{t('ai.settings.keyHint')}</p>
                        <button
                          onClick={() => { setApiKeyDraft(''); clearAIKey() }}
                          className="text-[10px] px-2 py-1 rounded border border-line text-chrome-ink-secondary hover:bg-chrome-muted flex-shrink-0"
                        >
                          {t('ai.settings.clear')}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Availability (mode / capability) — before any request */}
                {availability && !availability.ok && availability.reason !== 'provider_missing' && (
                  <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
                    {errorText(t, { reason: availability.reason ?? 'provider_unavailable' })}
                  </div>
                )}

                {/* Options — extraction only */}
                {action === 'extract' && (
                  <div className="space-y-2">
                    <label className="flex items-center gap-2 text-xs text-chrome-ink-secondary">
                      <input
                        type="checkbox"
                        checked={onlyEmpty}
                        disabled={phase === 'running'}
                        onChange={(e) => { setOnlyEmpty(e.target.checked); invalidateExtraction() }}
                      />
                      {t('ai.extract.onlyEmpty')}
                    </label>
                    <label className="flex items-center gap-2 text-xs text-chrome-ink-secondary">
                      <input
                        type="checkbox"
                        checked={includeMasked}
                        disabled={phase === 'running'}
                        onChange={(e) => { setIncludeMasked(e.target.checked); invalidateExtraction() }}
                      />
                      {t('ai.extract.includeMasked')}
                    </label>
                    {includeMasked && (
                      <p className="text-[11px] text-amber-600 pl-5">{t('ai.extract.includeMaskedWarning')}</p>
                    )}
                  </div>
                )}

                {/* Custom instruction — user-authored task, not document data */}
                {action === 'custom' && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-medium text-chrome-ink-secondary">
                      {t('ai.custom.instruction')}
                    </div>
                    <textarea
                      value={customInstruction}
                      onChange={(e) => setCustomInstruction(e.target.value)}
                      disabled={phase === 'running'}
                      rows={3}
                      maxLength={2000}
                      placeholder={t('ai.custom.placeholder')}
                      className="w-full text-sm px-3 py-2 border border-line rounded-md resize-y
                                 focus:outline-none focus:border-blue-400 focus:ring-1 focus:ring-blue-100"
                    />
                    <div className="flex items-center justify-between text-[11px] text-chrome-ink-muted">
                      <span>{t('ai.custom.hint')}</span>
                      <span>{customInstruction.length}/2000</span>
                    </div>
                  </div>
                )}

                {/* Source preview (text actions) */}
                {isTextAction(action) && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-medium text-chrome-ink-secondary">{t('ai.preview')}</div>
                    {preview && !preview.ok ? (
                      <div className="text-xs text-red-600">{errorText(t, preview)}</div>
                    ) : preview?.ok ? (
                      <>
                        <pre className="text-xs whitespace-pre-wrap break-words bg-chrome-subtle border border-line-subtle
                                        rounded-md px-3 py-2 max-h-28 overflow-y-auto text-chrome-ink-secondary font-mono">
                          {preview.value.sourceText || t('ai.source.cursor')}
                        </pre>
                        <div className="text-[11px] text-chrome-ink-muted">
                          {t('ai.sourceContextNote', { n: 600 })}
                        </div>
                      </>
                    ) : null}
                  </div>
                )}

                {/* Text output */}
                {isTextAction(action) && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <div className="text-[11px] font-medium text-chrome-ink-secondary">{t('ai.output')}</div>
                      {phase === 'running' && (
                        <div className="flex items-center gap-1 text-[11px] text-blue-600">
                          <Loader2 size={12} className="animate-spin" />
                          {t('ai.status.streaming')}
                        </div>
                      )}
                    </div>
                    <textarea
                      value={output}
                      onChange={(e) => setOutput(e.target.value)}
                      readOnly={phase === 'running'}
                      rows={9}
                      placeholder={t('ai.outputPlaceholder')}
                      className="w-full text-sm px-3 py-2 border border-line rounded-md resize-y
                                 focus:outline-none focus:border-blue-400 focus:ring-1 focus:ring-blue-100"
                    />
                    <div className="text-[11px] text-chrome-ink-muted">{t('ai.charCount', { n: output.length })}</div>
                    {suggestion && preview?.ok && (
                      <details className="rounded-md border border-line-subtle bg-chrome-subtle px-3 py-2">
                        <summary className="cursor-pointer text-[11px] font-medium text-chrome-ink-secondary">
                          {t('ai.diff.title')}
                        </summary>
                        <div className="mt-2 text-xs leading-5 break-words max-h-40 overflow-y-auto">
                          {!diff.removed && !diff.added ? (
                            <span className="text-chrome-ink-muted">{t('ai.diff.none')}</span>
                          ) : (
                            <>
                              {diff.prefix.length > 0 && (
                                <span className="text-chrome-ink-muted">
                                  {diff.prefix.length > 80 ? `…${diff.prefix.slice(-80)}` : diff.prefix}
                                </span>
                              )}
                              {diff.removed && (
                                <del className="bg-red-50 text-red-700">{diff.removed}</del>
                              )}
                              {diff.added && (
                                <ins className="bg-green-50 text-green-700 no-underline">{diff.added}</ins>
                              )}
                              {diff.suffix.length > 0 && (
                                <span className="text-chrome-ink-muted">
                                  {diff.suffix.length > 80 ? `${diff.suffix.slice(0, 80)}…` : diff.suffix}
                                </span>
                              )}
                            </>
                          )}
                        </div>
                      </details>
                    )}
                  </div>
                )}

                {/* Extraction result */}
                {action === 'extract' && extraction && (
                  <div className="space-y-2">
                    {extraction.sourceTruncated && (
                      <div className="text-[11px] text-amber-600">
                        {t('ai.extract.sourceTruncated', { n: extraction.sourceChars })}
                      </div>
                    )}
                    {extraction.proposals.length > 0 && (
                      <div className="flex items-center justify-between gap-2 text-[11px] text-chrome-ink-muted">
                        <span className="min-w-0">{t('ai.extract.editHint')}</span>
                        <button
                          onClick={toggleAllReady}
                          disabled={readyKeys.length === 0}
                          className="px-2 py-1 rounded border border-line text-chrome-ink-secondary
                                     hover:bg-chrome-muted disabled:opacity-50 disabled:cursor-not-allowed flex-shrink-0"
                        >
                          {allReadySelected ? t('ai.extract.selectNone') : t('ai.extract.selectAll')}
                        </button>
                      </div>
                    )}
                    {extraction.proposals.length === 0 ? (
                      <div className="text-xs text-chrome-ink-muted">{t('ai.extract.none')}</div>
                    ) : (
                      <div className="border border-line rounded-md overflow-hidden">
                        <div className="grid grid-cols-[26px_1.3fr_1fr_1fr_96px] gap-2 px-3 py-2
                                        bg-chrome-subtle text-[11px] font-medium text-chrome-ink-secondary border-b border-line-subtle">
                          <span />
                          <span>{t('ai.extract.field')}</span>
                          <span>{t('ai.extract.current')}</span>
                          <span>{t('ai.extract.proposed')}</span>
                          <span>{t('ai.extract.status')}</span>
                        </div>
                        <div className="max-h-[36vh] overflow-y-auto divide-y divide-line-subtle">
                          {extraction.proposals.map((p) => (
                            <div key={p.key} className="grid grid-cols-[26px_1.3fr_1fr_1fr_96px] gap-2 px-3 py-2 items-start text-xs">
                              <input
                                type="checkbox"
                                className="mt-0.5"
                                checked={selectedKeys.has(p.key)}
                                disabled={p.status !== 'ready'}
                                onChange={() => toggleKey(p.key)}
                              />
                              <div className="min-w-0">
                                <div className="text-chrome-ink-strong truncate">{p.name || p.key}</div>
                                <div className="text-[10px] text-chrome-ink-muted font-mono truncate">{p.key}</div>
                                {p.matchedOptionName && (
                                  <div className="text-[10px] text-blue-600">{t('ai.extract.matchedOptionName')}</div>
                                )}
                                {p.matchedByName && (
                                  <div className="text-[10px] text-blue-600">{t('ai.extract.matchedByName')}</div>
                                )}
                              </div>
                              <div className="text-chrome-ink-secondary break-words">
                                {p.currentDisplay ?? displayValue(p.current)}
                              </div>
                              <div className="text-chrome-ink-strong break-words">
                                {p.status === 'ready' ? (
                                  <input
                                    aria-label={t('ai.extract.proposed')}
                                    value={proposalOverrides[p.key]
                                      ?? p.proposedDisplay
                                      ?? displayValue(p.proposed)}
                                    onChange={(e) => {
                                      const value = e.target.value
                                      setProposalOverrides((prev) => ({ ...prev, [p.key]: value }))
                                    }}
                                    className="w-full text-xs px-1.5 py-1 border border-line rounded
                                               focus:outline-none focus:border-blue-400 focus:ring-1 focus:ring-blue-100"
                                  />
                                ) : displayValue(p.raw)}
                              </div>
                              <div className={
                                p.status === 'ready' ? 'text-green-600'
                                  : p.status === 'invalid' ? 'text-red-600'
                                    : 'text-chrome-ink-muted'
                              }>
                                {t(PROPOSAL_KEYS[p.status])}
                                {p.reason && p.status === 'invalid' && (
                                  <div className="text-[10px] break-all">
                                    {REASON_KEYS[p.reason] ? t(REASON_KEYS[p.reason]) : p.reason}
                                  </div>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                    {extraction.unmatched.length > 0 && (
                      <div className="text-[11px] text-amber-600">
                        {t('ai.extract.unmatched', { keys: extraction.unmatched.join(', ') })}
                      </div>
                    )}
                    {extraction.ambiguousKeys.length > 0 && (
                      <div className="text-[11px] text-amber-600">
                        {t('ai.extract.ambiguous', { keys: extraction.ambiguousKeys.join(', ') })}
                      </div>
                    )}
                    {extraction.excluded.length > 0 && (
                      <div className="text-[11px] text-chrome-ink-muted">
                        {t('ai.extract.excluded', {
                          items: extraction.excluded
                            .map((e) => `${e.name || e.key} (${t(EXCLUDE_KEYS[e.reason])})`)
                            .join(', '),
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* Review result */}
                {action === 'review' && review && (
                  <div className="space-y-2">
                    {review.sourceTruncated && (
                      <div className="text-[11px] text-amber-600">
                        {t('ai.review.sourceTruncated', { n: review.sourceChars })}
                      </div>
                    )}
                    {review.malformed > 0 && (
                      <div className="text-[11px] text-amber-600">
                        {t('ai.review.malformed', { n: review.malformed })}
                      </div>
                    )}
                    {review.issuesTruncated && (
                      <div className="text-[11px] text-amber-600">
                        {t('ai.review.truncated', { n: review.issues.length })}
                      </div>
                    )}
                    {review.issues.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1 text-[11px]">
                        <span className="text-chrome-ink-muted mr-1">
                          {t('ai.review.count', { n: review.issues.length })}
                        </span>
                        {(['all', 'error', 'warning', 'info'] as const).map((filter) => {
                          const label = filter === 'all'
                            ? t('ai.review.filter.all')
                            : t(SEVERITY_KEYS[filter])
                          const count = filter === 'all' ? review.issues.length : reviewCounts[filter]
                          return (
                            <button
                              key={filter}
                              onClick={() => setReviewFilter(filter)}
                              className={`px-2 py-1 rounded border transition-colors ${
                                reviewFilter === filter
                                  ? 'bg-blue-50 border-blue-200 text-blue-700'
                                  : 'border-line text-chrome-ink-secondary hover:bg-chrome-muted'
                              }`}
                            >
                              {label} ({count})
                            </button>
                          )
                        })}
                      </div>
                    )}
                    {review.issues.length === 0 ? (
                      <div className="text-xs text-chrome-ink-muted">{t('ai.review.none')}</div>
                    ) : filteredIssues.length === 0 ? (
                      <div className="text-xs text-chrome-ink-muted">{t('ai.review.filter.none')}</div>
                    ) : (
                      <div className="space-y-2 max-h-[46vh] overflow-y-auto">
                        {filteredIssues.map((issue, i) => (
                          <button
                            key={`${i}-${issue.message}`}
                            onClick={() => revealIssue(issue)}
                            disabled={!issue.paragraphPath}
                            className={`w-full text-left px-3 py-2 rounded-md border border-line-subtle transition-colors
                              ${issue.paragraphPath ? 'hover:bg-chrome-muted cursor-pointer' : 'cursor-default'}`}
                          >
                            <div className="flex items-center gap-2">
                              <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium
                                ${issue.severity === 'error' ? 'bg-red-100 text-red-700'
                                  : issue.severity === 'warning' ? 'bg-amber-100 text-amber-700'
                                    : 'bg-blue-100 text-blue-700'}`}>
                                {t(SEVERITY_KEYS[issue.severity])}
                              </span>
                              <span className="text-xs text-chrome-ink-strong flex-1">{issue.message}</span>
                              <span className="text-[10px] text-chrome-ink-muted">{t(ANCHOR_KEYS[issue.anchor])}</span>
                            </div>
                            {issue.quote && (
                              <div className="mt-1 text-[11px] text-chrome-ink-muted italic break-words">
                                “{issue.quote}”
                              </div>
                            )}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Error / notice */}
                {error && (
                  <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-md px-3 py-2">
                    {errorText(t, error)}
                  </div>
                )}
                {notice && (
                  <div className="text-xs text-green-700 bg-green-50 border border-green-200 rounded-md px-3 py-2">
                    {notice}
                  </div>
                )}
              </div>

              {/* Footer */}
              <div className="flex items-center justify-between gap-2 px-5 py-3 border-t border-line-subtle flex-shrink-0">
                <div className="flex items-center gap-2">
                  {action === 'extract' && extraction && (
                    <button
                      onClick={applyFields}
                      disabled={readySelected === 0}
                      className="px-3 py-1.5 text-xs rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed">
                      {t('ai.extract.applySelected', { n: readySelected })}
                    </button>
                  )}
                  {isTextAction(action) && suggestion && (
                    <button
                      onClick={applyText}
                      disabled={phase === 'running' || output.trim().length === 0}
                      className="px-3 py-1.5 text-xs rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed">
                      {suggestion.insertOnly ? t('ai.insertAtCursor') : t('ai.replaceSelection')}
                    </button>
                  )}
                  {isTextAction(action) && output && (
                    <button onClick={copyOutput}
                            className="flex items-center gap-1 px-3 py-1.5 text-xs rounded border border-line text-chrome-ink-secondary hover:bg-chrome-muted">
                      <Copy size={12} />
                      {copied ? t('ai.copied') : t('ai.copy')}
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button onClick={onClose}
                          className="px-3 py-1.5 text-xs rounded border border-line text-chrome-ink-secondary hover:bg-chrome-muted">
                    {t('common.close')}
                  </button>
                  {phase === 'running' ? (
                    <button onClick={stop}
                            className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded bg-chrome-strong text-chrome-ink-secondary hover:bg-chrome-muted">
                      <Loader2 size={12} className="animate-spin" />
                      {t('ai.stop')}
                    </button>
                  ) : (
                    <button onClick={run}
                            disabled={
                              (isTextAction(action) && preview !== null && !preview.ok)
                              || (action === 'custom' && customInstruction.trim().length === 0)
                              || (availability !== null && !availability.ok)
                            }
                            className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded bg-blue-600 text-white hover:bg-blue-700
                                       disabled:opacity-50 disabled:cursor-not-allowed">
                      <Sparkles size={12} />
                      {suggestion || extraction || review ? t('ai.regenerate') : runLabel}
                    </button>
                  )}
                </div>
              </div>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
