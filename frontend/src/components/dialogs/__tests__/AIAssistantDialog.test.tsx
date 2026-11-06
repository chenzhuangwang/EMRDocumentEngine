// Copyright (c) 2026 陈庄旺.
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// SPDX-License-Identifier: MPL-2.0

// ============================================================
// AIAssistantDialog — 接线验证 (契约 §12.15)
//
// 组件只做呈现与决策; 这里锁住三条真实接线:
//   1. 未配置 Provider 时如实说明, 不假装可用;
//   2. 外发前有同意门, 同意后才出现动作;
//   3. 生成 → 预览 → 应用 走的是 Editor AI 门面, 不是组件自己拼命令。
// ============================================================

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { AIAssistantDialog } from '../AIAssistantDialog'
import { grantAIConsent, revokeAIConsent } from '@/platform/ai/consent'

const state: {
  editor: Record<string, unknown> | null
} = { editor: null }

vi.mock('@/components/editor/EditorProvider', () => ({
  useEditor: () => state.editor,
  useEditorReady: () => true,
  // 组件只读选区是否激活; 给一个最小投影即可
  useEditorStoreSnapshot: (selector: (s: unknown) => unknown) =>
    selector({ runtime: { selection: { active: true } } }),
}))

const providerInfo = {
  id: 'fake',
  label: 'Fake AI',
  network: true,
  capabilities: ['text', 'extract', 'review'] as const,
}

function fakeEditor(overrides: Record<string, unknown> = {}) {
  return {
    getAIProviderInfo: () => providerInfo,
    getAIAvailability: () => ({ ok: true, provider: providerInfo }),
    previewAITextAction: vi.fn(() => ({
      ok: true,
      value: { sourceText: '原始文本', before: '', after: '', insertOnly: false, sourceChars: 4, region: 'body' },
    })),
    cancelAI: vi.fn(),
    streamAITextAction: vi.fn(async (_action: string, onDelta: (d: string, acc: string) => void) => {
      onDelta('改写', '改写')
      return {
        ok: true,
        value: {
          id: 'sug-1',
          action: 'polish',
          providerId: 'fake',
          source: {
            documentId: 'doc', anchor: { paragraphPath: ['doc', 'p'], offset: 0 },
            focus: { paragraphPath: ['doc', 'p'], offset: 4 }, original: '原始文本',
            paragraphText: '原始文本', structureVersion: 1,
          },
          replacement: '改写',
          insertOnly: false,
          createdAt: 1,
        },
      }
    }),
    applyAITextSuggestion: vi.fn(() => ({ ok: true, value: { appliedChars: 2, multiline: false } })),
    extractAIFields: vi.fn(async () => ({
      ok: true,
      value: {
        providerId: 'fake', documentId: 'doc',
        proposals: [{
          key: 'DE001', nodeId: 'st1', name: '主诉', status: 'ready', proposed: '头痛',
          proposedDisplay: '头痛', current: undefined, raw: '头痛',
          spec: {
            key: 'DE001', name: '主诉', placeholder: '', required: false, masked: false,
            dataType: 'S1', filled: false,
          },
        }],
        excluded: [], includeMasked: false,
        unmatched: [], ambiguousKeys: [], sourceChars: 10, sourceTruncated: false, createdAt: 1,
      },
    })),
    applyAIFieldExtraction: vi.fn(() => ({
      ok: true,
      value: { applied: [{ key: 'DE001' }], rejected: [], ambiguous: [], unmatched: [], staleKeys: [] },
    })),
    reviewAIQuality: vi.fn(async () => ({
      ok: true,
      value: {
        providerId: 'fake',
        issues: [{
          severity: 'warning', message: '缺少睡眠记录', quote: '精神可', anchor: 'exact',
          paragraphPath: ['doc', 'p'], startOffset: 0,
        }],
        sourceChars: 10, sourceTruncated: false, malformed: 0, issuesTruncated: false, createdAt: 1,
      },
    })),
    collapseSelectionToPoint: vi.fn(),
    focus: vi.fn(),
    ...overrides,
  }
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  revokeAIConsent()
  state.editor = fakeEditor()
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('AIAssistantDialog', () => {
  it('未配置 Provider → 如实显示未配置, 不渲染动作', () => {
    state.editor = fakeEditor({ getAIProviderInfo: () => null })
    render(<AIAssistantDialog open onClose={() => {}} initialAction="polish" />)
    expect(screen.getByText('未配置 AI 服务')).toBeTruthy()
    expect(screen.queryByText('润色')).toBeNull()
  })

  it('外发前先经过同意门; 同意后才出现动作', async () => {
    render(<AIAssistantDialog open onClose={() => {}} initialAction="polish" />)
    expect(screen.getByText('把内容发送到 AI 服务？')).toBeTruthy()
    expect(screen.queryByText('润色')).toBeNull()

    fireEvent.click(screen.getByText('同意并继续'))
    await waitFor(() => expect(screen.getByText('润色')).toBeTruthy())
  })

  it('生成 → 输出进入可编辑预览 → 应用调用 Editor 门面并关闭', async () => {
    grantAIConsent('fake')
    const onClose = vi.fn()
    render(<AIAssistantDialog open onClose={onClose} initialAction="polish" />)

    fireEvent.click(screen.getByText('生成'))
    await waitFor(() => {
      const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
      expect(textarea.value).toBe('改写')
    })

    fireEvent.click(screen.getByText('替换选区'))
    const editor = state.editor as Record<string, ReturnType<typeof vi.fn>>
    expect(editor.applyAITextSuggestion).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('自定义指令为空时禁用生成; 填写后连同指令交给引擎', async () => {
    grantAIConsent('fake')
    render(<AIAssistantDialog open onClose={() => {}} initialAction="custom" />)

    const instruction = screen.getByPlaceholderText('例如：改为更正式的病程记录语气，保留所有事实。')
    const generate = screen.getByText('生成') as HTMLButtonElement
    expect(generate.disabled).toBe(true)

    fireEvent.change(instruction, { target: { value: '改成正式语气' } })
    expect(generate.disabled).toBe(false)
    fireEvent.click(generate)
    await waitFor(() => expect(screen.getByText('替换选区')).toBeTruthy())

    const editor = state.editor as Record<string, ReturnType<typeof vi.fn>>
    expect(editor.streamAITextAction).toHaveBeenCalledWith(
      'custom',
      expect.any(Function),
      expect.objectContaining({ instruction: '改成正式语气' }),
    )
  })

  it('字段抽取结果表出现, 应用把选中的键交给 Editor', async () => {
    grantAIConsent('fake')
    render(<AIAssistantDialog open onClose={() => {}} initialAction="extract" />)

    fireEvent.click(screen.getByText('生成'))
    await waitFor(() => expect(screen.getByText('主诉')).toBeTruthy())

    const proposed = screen.getByLabelText('建议值') as HTMLInputElement
    fireEvent.change(proposed, { target: { value: '发热' } })
    fireEvent.click(screen.getByText('应用选中字段 (1)'))
    const editor = state.editor as Record<string, ReturnType<typeof vi.fn>>
    expect(editor.applyAIFieldExtraction).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: 'doc' }),
      ['DE001'],
      { DE001: '发热' },
    )
  })

  it('质控引用可定位时点击 → 折叠到该位置并关闭', async () => {
    grantAIConsent('fake')
    const onClose = vi.fn()
    render(<AIAssistantDialog open onClose={onClose} initialAction="review" />)

    fireEvent.click(screen.getByText('开始审阅'))
    await waitFor(() => expect(screen.getByText('缺少睡眠记录')).toBeTruthy())

    fireEvent.click(screen.getByText('缺少睡眠记录'))
    const editor = state.editor as Record<string, ReturnType<typeof vi.fn>>
    expect(editor.collapseSelectionToPoint).toHaveBeenCalledWith(['doc', 'p'], 0)
    expect(onClose).toHaveBeenCalled()
  })

  it('提供 onLocate 时, 审阅定位交给页面 (含滚动) 而不是只折叠光标', async () => {
    grantAIConsent('fake')
    const onLocate = vi.fn()
    const onClose = vi.fn()
    render(
      <AIAssistantDialog
        open
        onClose={onClose}
        onLocate={onLocate}
        initialAction="review"
      />,
    )

    fireEvent.click(screen.getByText('开始审阅'))
    await waitFor(() => expect(screen.getByText('缺少睡眠记录')).toBeTruthy())
    fireEvent.click(screen.getByText('缺少睡眠记录'))

    expect(onLocate).toHaveBeenCalledWith(['doc', 'p'], 0)
    expect(onClose).toHaveBeenCalled()
  })

  it('审阅可按严重度筛选, 筛选后列表只显示对应条目', async () => {
    grantAIConsent('fake')
    state.editor = fakeEditor({
      reviewAIQuality: vi.fn(async () => ({
        ok: true,
        value: {
          providerId: 'fake',
          issues: [
            {
              severity: 'warning', message: '缺少睡眠记录', quote: '精神可', anchor: 'exact',
              paragraphPath: ['doc', 'p'], startOffset: 0,
            },
            {
              severity: 'error', message: '缺少诊断', quote: '诊断', anchor: 'none',
            },
          ],
          sourceChars: 10, sourceTruncated: false, malformed: 0, issuesTruncated: false, createdAt: 1,
        },
      })),
    })
    render(<AIAssistantDialog open onClose={() => {}} initialAction="review" />)

    fireEvent.click(screen.getByText('开始审阅'))
    await waitFor(() => expect(screen.getByText('缺少睡眠记录')).toBeTruthy())
    expect(screen.getByText('缺少诊断')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '错误 (1)' }))
    expect(screen.queryByText('缺少睡眠记录')).toBeNull()
    expect(screen.getByText('缺少诊断')).toBeTruthy()
  })
})
