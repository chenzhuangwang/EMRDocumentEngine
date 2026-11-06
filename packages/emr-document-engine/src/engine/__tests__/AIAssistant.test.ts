// Copyright (c) 2026 陈庄旺.
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// SPDX-License-Identifier: MPL-2.0

// ================================================================
// AIAssistant — 引擎级 AI 辅助 (契约 §12.15)
//
// 这些用例锁住四件事:
//   1. 建议不自动落盘; 应用 = 一次 macro = 一个撤销单元, undo 逐字节还原;
//   2. 生成后文档变过 → stale_range, 绝不覆盖用户已改内容;
//   3. 字段抽取值过 validateControlValue, 撞键/未匹配/无效值都如实报告;
//   4. 脱敏字段默认既不出域也不可写; 引擎自身不触网 (Provider 是注入桩)。
// ================================================================

import { describe, it, expect, afterEach } from 'vitest'
import { Editor } from '../Editor'
import { createDomEditorHost } from '../../platform/dom'
import {
  createDocument, createParagraph, createTextNode, createSmartTextNode,
} from '../document/factory/ElementFormatter'
import type {
  BaseNode, DocumentTree, ElementMeta,
} from '../document/core/DocumentModel'
import type {
  AICompletionRequest, AIProvider, AIProviderCapability,
} from '../ai/AITypes'

const mounted: Editor[] = []

function mountEditor(doc: DocumentTree): Editor {
  const host = createDomEditorHost()
  const container = document.createElement('div')
  document.body.appendChild(container)
  host.surface.mount(container)
  host.input.mount(container)
  const editor = new Editor(host, doc)
  editor.setDocument(doc)
  mounted.push(editor)
  return editor
}

afterEach(() => {
  for (const editor of mounted.splice(0)) editor.destroy()
  document.body.innerHTML = ''
})

function buildDoc(
  build: (doc: DocumentTree, add: (node: BaseNode) => void) => void,
): DocumentTree {
  const doc = createDocument('AI 测试')
  const nodes: Record<string, BaseNode> = { [doc.id]: doc as unknown as BaseNode }
  build(doc, (node) => { nodes[node.id] = node })
  ;(doc as unknown as DocumentTree & { nodes?: Record<string, BaseNode> }).nodes = nodes
  return doc
}

function paraText(editor: Editor, paraId: string): string {
  const pool = editor.getPool()
  const para = pool.nodes.get(paraId) as { children?: readonly string[] } | undefined
  let out = ''
  for (const childId of para?.children ?? []) {
    const node = pool.nodes.get(childId) as
      | { type?: string; text?: string; value?: unknown }
      | undefined
    if (!node) continue
    if (node.type === 'text') out += node.text ?? ''
    else if (node.type === 'smarttext') {
      out += typeof node.value === 'string' ? node.value : (node.text ?? '')
    }
  }
  return out
}

function select(
  editor: Editor,
  doc: DocumentTree,
  anchorPara: string, anchorOffset: number,
  focusPara: string, focusOffset: number,
): void {
  editor.getStore().setSelection({
    anchor: { paragraphPath: [doc.id, anchorPara], offset: anchorOffset, visible: true },
    focus: { paragraphPath: [doc.id, focusPara], offset: focusOffset, visible: true },
    active: true,
    granularity: 'character',
  })
}

function fakeProvider(
  text: string,
  capabilities: AIProviderCapability[] = ['text', 'extract', 'review'],
  onComplete?: (request: AICompletionRequest) => void,
): AIProvider {
  return {
    info: () => ({ id: 'fake', label: 'Fake AI', network: false, capabilities }),
    async complete(request) {
      onComplete?.(request)
      return { text }
    },
  }
}

function element(overrides: Partial<ElementMeta> = {}): ElementMeta {
  return {
    code: { internal: 'DE001', dataElement: 'DE001' },
    name: '主诉',
    format: {
      dataType: 'S1',
      enums: { data: [{ value: 'a', name: '甲' }, { value: 'b', name: '乙' }] },
    },
    ...overrides,
  }
}

// ================================================================
// 文本动作
// ================================================================

describe('AIAssistant — 文本动作', () => {
  it('无 Provider → provider_missing', async () => {
    const doc = buildDoc((d, add) => {
      const t = createTextNode('患者今日精神可。')
      const p = createParagraph([t.id])
      add(t); add(p)
      d.body.children = [p.id]
    })
    const editor = mountEditor(doc)
    const result = await editor.runAITextAction('polish')
    expect(result).toEqual({ ok: false, reason: 'provider_missing' })
  })

  it('选区全文改写 → 应用是一次撤销单元, undo 逐字节还原', async () => {
    const doc = buildDoc((d, add) => {
      const t = createTextNode('患者今日精神可。')
      const p = createParagraph([t.id])
      add(t); add(p)
      d.body.children = [p.id]
    })
    const editor = mountEditor(doc)
    const before = editor.getSerializedDocument()
    const paraId = doc.body.children[0]
    select(editor, doc, paraId, 0, paraId, 8)
    editor.setAIProvider(fakeProvider('患者今日精神状态良好。'))

    const run = await editor.runAITextAction('rewrite')
    expect(run.ok).toBe(true)
    if (!run.ok) return
    expect(run.value.replacement).toBe('患者今日精神状态良好。')

    // 生成本身不改文档
    expect(editor.getSerializedDocument()).toBe(before)

    const applied = editor.applyAITextSuggestion(run.value)
    expect(applied.ok).toBe(true)
    expect(paraText(editor, paraId)).toBe('患者今日精神状态良好。')
    expect(editor.canUndo()).toBe(true)

    editor.undo()
    expect(editor.getSerializedDocument()).toBe(before)
    editor.redo()
    expect(paraText(editor, paraId)).toBe('患者今日精神状态良好。')
  })

  it('自定义指令: 空/超长在触网前拒绝, 合法指令进入提示词并保存 provenance', async () => {
    const doc = buildDoc((d, add) => {
      const t = createTextNode('原始文字')
      const p = createParagraph([t.id])
      add(t); add(p)
      d.body.children = [p.id]
    })
    const editor = mountEditor(doc)
    let prompt = ''
    let calls = 0
    editor.setAIProvider(fakeProvider('改写后', ['text'], (req) => {
      prompt = req.prompt
      calls++
    }))

    const empty = await editor.runAITextAction('custom')
    expect(empty).toMatchObject({ ok: false, reason: 'invalid_instruction', detail: 'empty' })
    expect(calls).toBe(0)

    const tooLong = await editor.runAITextAction('custom', { instruction: 'x'.repeat(2001) })
    expect(tooLong).toMatchObject({ ok: false, reason: 'invalid_instruction', detail: 'too_long' })
    expect(calls).toBe(0)

    const ok = await editor.runAITextAction('custom', { instruction: '改成正式语气' })
    expect(ok.ok).toBe(true)
    if (!ok.ok) return
    expect(prompt).toContain('改成正式语气')
    expect(ok.value.instruction).toBe('改成正式语气')

    const before = editor.getSerializedDocument()
    expect(editor.applyAITextSuggestion(ok.value).ok).toBe(true)
    expect(paraText(editor, doc.body.children[0])).toBe('改写后')
    editor.undo()
    expect(editor.getSerializedDocument()).toBe(before)
  })

  it('生成后文档变过 → stale_range, 不覆盖用户改动', async () => {
    const doc = buildDoc((d, add) => {
      const t = createTextNode('原始文字')
      const p = createParagraph([t.id])
      add(t); add(p)
      d.body.children = [p.id]
    })
    const editor = mountEditor(doc)
    const paraId = doc.body.children[0]
    select(editor, doc, paraId, 0, paraId, 4)
    editor.setAIProvider(fakeProvider('改写后'))

    const run = await editor.runAITextAction('rewrite')
    expect(run.ok).toBe(true)
    if (!run.ok) return

    // 用户先改了选区内的文字
    editor.execCommand(new (await import('../command/commands/InsertTextCommand')).InsertTextCommand(
      'user-edit', Date.now(), 'user', [doc.id, paraId], 0, 'X',
    ))
    expect(paraText(editor, paraId)).toBe('X原始文字')

    const applied = editor.applyAITextSuggestion(run.value)
    expect(applied).toEqual({ ok: false, reason: 'stale_range' })
    expect(paraText(editor, paraId)).toBe('X原始文字')
  })

  it('只读模式 → mode_not_editable', async () => {
    const doc = buildDoc((d, add) => {
      const t = createTextNode('文字')
      const p = createParagraph([t.id])
      add(t); add(p)
      d.body.children = [p.id]
    })
    const editor = mountEditor(doc)
    editor.setAIProvider(fakeProvider('改写'))
    editor.setMode('readonly')
    const result = await editor.runAITextAction('polish')
    expect(result).toEqual({ ok: false, reason: 'mode_not_editable' })
  })

  it('选区含控件 → unsupported_selection (绝不整体替换删掉控件)', async () => {
    const doc = buildDoc((d, add) => {
      const t = createTextNode('主诉：')
      const st = createSmartTextNode('[主诉]', element())
      const p = createParagraph([t.id, st.id])
      add(t); add(st); add(p)
      d.body.children = [p.id]
    })
    const editor = mountEditor(doc)
    const paraId = doc.body.children[0]
    select(editor, doc, paraId, 0, paraId, 6)
    editor.setAIProvider(fakeProvider('改写'))
    const result = await editor.runAITextAction('rewrite')
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reason).toBe('unsupported_selection')
    expect(result.detail).toBe('contains_non_text')
  })

  it('选区含待删修订文字 → unsupported_selection (不把已删文字当可改写源)', async () => {
    const doc = buildDoc((d, add) => {
      const keep = createTextNode('现病史：')
      const gone = createTextNode('旧内容')
      ;(gone as unknown as { revision?: { type: 'delete' } }).revision = { type: 'delete' }
      const p = createParagraph([keep.id, gone.id])
      add(keep); add(gone); add(p)
      d.body.children = [p.id]
    })
    const editor = mountEditor(doc)
    const paraId = doc.body.children[0]
    select(editor, doc, paraId, 0, paraId, 6)
    editor.setAIProvider(fakeProvider('改写'))
    const result = await editor.runAITextAction('rewrite')
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reason).toBe('unsupported_selection')
    expect(result.detail).toBe('contains_revision_delete')
  })

  it('跨段落选区 → 应用后一段撤销可整体还原', async () => {
    const doc = buildDoc((d, add) => {
      const t1 = createTextNode('第一段')
      const p1 = createParagraph([t1.id])
      const t2 = createTextNode('第二段')
      const p2 = createParagraph([t2.id])
      add(t1); add(p1); add(t2); add(p2)
      d.body.children = [p1.id, p2.id]
    })
    const editor = mountEditor(doc)
    const before = editor.getSerializedDocument()
    const [p1, p2] = doc.body.children
    select(editor, doc, p1, 0, p2, 3)
    editor.setAIProvider(fakeProvider('合并后'))

    const run = await editor.runAITextAction('rewrite')
    expect(run.ok).toBe(true)
    if (!run.ok) return
    const applied = editor.applyAITextSuggestion(run.value)
    expect(applied.ok).toBe(true)
    expect(paraText(editor, p1)).toContain('合并后')

    editor.undo()
    expect(editor.getSerializedDocument()).toBe(before)
  })

  it('流式回调 + cancelAI → aborted, 不产生建议', async () => {
    const doc = buildDoc((d, add) => {
      const t = createTextNode('文字')
      const p = createParagraph([t.id])
      add(t); add(p)
      d.body.children = [p.id]
    })
    const editor = mountEditor(doc)
    const paraId = doc.body.children[0]
    select(editor, doc, paraId, 0, paraId, 2)
    const provider: AIProvider = {
      info: () => ({ id: 'stream', label: 'Stream', network: false, capabilities: ['text'] }),
      complete: async () => ({ text: '不应走到这里' }),
      async *stream() {
        yield '第一'
        yield '第二'
      },
    }
    editor.setAIProvider(provider)

    const deltas: string[] = []
    const run = await editor.streamAITextAction('polish', (delta) => {
      deltas.push(delta)
      editor.cancelAI()
    })
    expect(deltas).toEqual(['第一'])
    expect(run.ok).toBe(false)
    if (run.ok) return
    expect(run.reason).toBe('aborted')
  })

  it('Provider 不理会 AbortSignal 时, timeout 仍会结算', async () => {
    const doc = buildDoc((d, add) => {
      const t = createTextNode('文字')
      const p = createParagraph([t.id])
      add(t); add(p)
      d.body.children = [p.id]
    })
    const editor = mountEditor(doc)
    const paraId = doc.body.children[0]
    select(editor, doc, paraId, 0, paraId, 2)
    editor.setAIProvider({
      info: () => ({ id: 'hang', label: 'Hang', network: false, capabilities: ['text'] }),
      // 永远不 resolve, 也不看 signal
      complete: () => new Promise(() => { /* never */ }),
    })

    const run = await editor.runAITextAction('polish', { timeoutMs: 10 })
    expect(run).toEqual({ ok: false, reason: 'timeout' })
  })

  it('同一条建议不能应用两次', async () => {
    const doc = buildDoc((d, add) => {
      const t = createTextNode('头痛')
      const p = createParagraph([t.id])
      add(t); add(p)
      d.body.children = [p.id]
    })
    const editor = mountEditor(doc)
    const paraId = doc.body.children[0]
    select(editor, doc, paraId, 0, paraId, 2)
    editor.setAIProvider(fakeProvider('头痛三天。'))

    const run = await editor.runAITextAction('expand')
    expect(run.ok).toBe(true)
    if (!run.ok) return

    expect(editor.applyAITextSuggestion(run.value).ok).toBe(true)
    const second = editor.applyAITextSuggestion(run.value)
    expect(second).toEqual({ ok: false, reason: 'already_applied' })
  })

  it('全文选择不可整体改写 (Ctrl+A + 摘要不能清空正文)', async () => {
    const doc = buildDoc((d, add) => {
      const t1 = createTextNode('第一段')
      const p1 = createParagraph([t1.id])
      const t2 = createTextNode('第二段')
      const p2 = createParagraph([t2.id])
      add(t1); add(p1); add(t2); add(p2)
      d.body.children = [p1.id, p2.id]
    })
    const editor = mountEditor(doc)
    editor.selectAll()
    editor.setAIProvider(fakeProvider('摘要'))
    const result = await editor.runAITextAction('summarize')
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reason).toBe('unsupported_selection')
    expect(result.detail).toBe('document_selected')
  })

  it('输出中的换行按软换行插入 (不拆段), 且多行结果可一次撤销', async () => {
    const doc = buildDoc((d, add) => {
      const t = createTextNode('原文')
      const p = createParagraph([t.id])
      add(t); add(p)
      d.body.children = [p.id]
    })
    const editor = mountEditor(doc)
    const before = editor.getSerializedDocument()
    const paraId = doc.body.children[0]
    select(editor, doc, paraId, 0, paraId, 2)
    editor.setAIProvider(fakeProvider('第一行\n第二行'))

    const run = await editor.runAITextAction('rewrite')
    expect(run.ok).toBe(true)
    if (!run.ok) return
    expect(editor.applyAITextSuggestion(run.value).ok).toBe(true)
    expect(doc.body.children).toHaveLength(1)
    expect(paraText(editor, paraId)).toBe('第一行\n第二行')

    editor.undo()
    expect(editor.getSerializedDocument()).toBe(before)
  })

  it('请求期间换文档 → 取消在途请求, 旧结果不落到新文档', async () => {
    const docA = buildDoc((d, add) => {
      const t = createTextNode('A 文档')
      const p = createParagraph([t.id])
      add(t); add(p)
      d.body.children = [p.id]
    })
    const editor = mountEditor(docA)
    const paraId = docA.body.children[0]
    select(editor, docA, paraId, 0, paraId, 4)

    let resolveComplete: ((v: { text: string }) => void) | undefined
    editor.setAIProvider({
      info: () => ({ id: 'slow', label: 'Slow', network: false, capabilities: ['text'] }),
      complete: () => new Promise((resolve) => { resolveComplete = resolve }),
    })
    const runPromise = editor.runAITextAction('polish')
    await Promise.resolve()

    const docB = buildDoc((d, add) => {
      const t = createTextNode('B 文档')
      const p = createParagraph([t.id])
      add(t); add(p)
      d.body.children = [p.id]
    })
    editor.setDocument(docB)
    resolveComplete?.({ text: '旧结果' })

    const run = await runPromise
    expect(run).toEqual({ ok: false, reason: 'aborted' })
    expect((() => {
      const pool = editor.getPool()
      const para = pool.nodes.get(docB.body.children[0]) as { children?: readonly string[] } | undefined
      return (pool.nodes.get(para?.children?.[0] ?? '') as { text?: string } | undefined)?.text
    })()).toBe('B 文档')
  })

  it('Provider.info() 抛错 → provider_unavailable, 不炸渲染/请求', async () => {
    const doc = buildDoc((d, add) => {
      const t = createTextNode('文字')
      const p = createParagraph([t.id])
      add(t); add(p)
      d.body.children = [p.id]
    })
    const editor = mountEditor(doc)
    editor.setAIProvider({
      info: () => { throw new Error('broken provider') },
      complete: async () => ({ text: 'x' }),
    })
    const result = await editor.runAITextAction('polish')
    expect(result).toEqual({ ok: false, reason: 'provider_unavailable' })
  })
})

// ================================================================
// 字段抽取
// ================================================================

function fieldDoc(extra?: (add: (node: BaseNode) => void) => BaseNode): DocumentTree {
  return buildDoc((d, add) => {
    const t = createTextNode('患者主诉：头痛三天。')
    const st = createSmartTextNode('[主诉]', element())
    const p = createParagraph([t.id, st.id])
    add(t); add(st); add(p)
    d.body.children = [p.id]
    if (extra) {
      const node = extra(add)
      add(node)
    }
  })
}

function firstSmartTextId(doc: DocumentTree): string {
  const nodes = (doc as unknown as { nodes: Record<string, { type: string; id: string }> }).nodes
  const node = Object.values(nodes).find((n) => n.type === 'smarttext')
  if (!node) throw new Error('smarttext not found')
  return node.id
}

describe('AIAssistant — 字段抽取', () => {
  it('按绑定键抽取 → ready; 应用一个撤销单元; undo 还原', async () => {
    const doc = fieldDoc()
    const editor = mountEditor(doc)
    const before = editor.getSerializedDocument()
    editor.setAIProvider(fakeProvider('{"DE001":"b"}'))

    const result = await editor.extractAIFields()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.proposals).toHaveLength(1)
    expect(result.value.proposals[0]).toMatchObject({
      key: 'DE001', status: 'ready', proposed: 'b',
    })

    const applied = editor.applyAIFieldExtraction(result.value)
    expect(applied.ok).toBe(true)
    if (!applied.ok) return
    expect(applied.value.applied).toHaveLength(1)
    expect(editor.getControlValue(result.value.proposals[0].nodeId)).toBe('b')

    editor.undo()
    expect(editor.getSerializedDocument()).toBe(before)
  })

  it('用户改写建议值 → 重新归一化/校验后写入; 一次撤销还原', async () => {
    const doc = fieldDoc()
    const editor = mountEditor(doc)
    const before = editor.getSerializedDocument()
    editor.setAIProvider(fakeProvider('{"DE001":"b"}'))
    const result = await editor.extractAIFields()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const nodeId = result.value.proposals[0].nodeId

    const applied = editor.applyAIFieldExtraction(result.value, undefined, { DE001: '甲' })
    expect(applied.ok).toBe(true)
    if (!applied.ok) return
    expect(applied.value.applied).toHaveLength(1)
    expect(editor.getControlValue(nodeId)).toBe('a')

    editor.undo()
    expect(editor.getSerializedDocument()).toBe(before)
  })

  it('用户改写建议值非法 → 进入 rejected, 不写文档', async () => {
    const doc = fieldDoc()
    const editor = mountEditor(doc)
    const before = editor.getSerializedDocument()
    editor.setAIProvider(fakeProvider('{"DE001":"b"}'))
    const result = await editor.extractAIFields()
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const applied = editor.applyAIFieldExtraction(result.value, undefined, { DE001: 'zzz' })
    expect(applied.ok).toBe(true)
    if (!applied.ok) return
    expect(applied.value.applied).toHaveLength(0)
    expect(applied.value.rejected).toEqual([
      { key: 'DE001', reason: 'enum_value_not_allowed' },
    ])
    expect(editor.getSerializedDocument()).toBe(before)
  })

  it('显示名唯一命中 → 换成机器码并明示 matchedOptionName', async () => {
    const doc = fieldDoc()
    const editor = mountEditor(doc)
    editor.setAIProvider(fakeProvider('{"DE001":"乙"}'))
    const result = await editor.extractAIFields()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.proposals[0]).toMatchObject({
      status: 'ready', proposed: 'b', matchedOptionName: true,
    })
  })

  it('字段名命中 → matchedByName', async () => {
    const doc = fieldDoc()
    const editor = mountEditor(doc)
    editor.setAIProvider(fakeProvider('{"主诉":"a"}'))
    const result = await editor.extractAIFields()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.proposals[0]).toMatchObject({
      status: 'ready', proposed: 'a', matchedByName: true,
    })
  })

  it('非法枚举值 → invalid, 不写入', async () => {
    const doc = fieldDoc()
    const editor = mountEditor(doc)
    editor.setAIProvider(fakeProvider('{"DE001":"zzz"}'))
    const result = await editor.extractAIFields()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.proposals[0].status).toBe('invalid')
    expect(result.value.proposals[0].reason).toBe('enum_value_not_allowed')
    const applied = editor.applyAIFieldExtraction(result.value)
    expect(applied.ok).toBe(true)
    if (!applied.ok) return
    expect(applied.value.applied).toHaveLength(0)
  })

  it('已填字段默认跳过; overwriteFilled 才覆盖', async () => {
    const doc = fieldDoc()
    const editor = mountEditor(doc)
    const nodeId = firstSmartTextId(doc)
    editor.setControlValue(nodeId, 'a')
    editor.setAIProvider(fakeProvider('{"DE001":"b"}'))

    const skipped = await editor.extractAIFields()
    expect(skipped.ok).toBe(true)
    if (!skipped.ok) return
    expect(skipped.value.proposals[0].status).toBe('skipped_filled')

    const overwrite = await editor.extractAIFields({ overwriteFilled: true })
    expect(overwrite.ok).toBe(true)
    if (!overwrite.ok) return
    expect(overwrite.value.proposals[0].status).toBe('ready')
  })

  it('默认提示词不携带 current 值 (只有 filled 与候选)', async () => {
    const doc = fieldDoc()
    const editor = mountEditor(doc)
    const nodeId = firstSmartTextId(doc)
    editor.setControlValue(nodeId, 'a')
    let prompt = ''
    editor.setAIProvider(fakeProvider('{"DE001":"b"}', ['text', 'extract', 'review'], (req) => {
      prompt = req.prompt
    }))
    const result = await editor.extractAIFields({ overwriteFilled: true })
    expect(result.ok).toBe(true)
    expect(prompt).not.toContain('"current"')
  })

  it('公式派生 / 不可编辑控件不参与抽取, 并进入 excluded', async () => {
    const formulaDoc = fieldDoc()
    const formulaEditor = mountEditor(formulaDoc)
    const formulaId = firstSmartTextId(formulaDoc)
    formulaEditor.setControlDefinition(formulaId, { formula: '1+1' })
    formulaEditor.setAIProvider(fakeProvider('{}'))
    const formulaResult = await formulaEditor.extractAIFields()
    expect(formulaResult.ok).toBe(true)
    if (!formulaResult.ok) return
    expect(formulaResult.value.proposals).toHaveLength(0)
    expect(formulaResult.value.excluded).toEqual([
      expect.objectContaining({ key: 'DE001', reason: 'formula' }),
    ])

    const lockedDoc = fieldDoc()
    const lockedEditor = mountEditor(lockedDoc)
    const lockedId = firstSmartTextId(lockedDoc)
    lockedEditor.setControlDefinition(lockedId, { editable: false })
    lockedEditor.setAIProvider(fakeProvider('{}'))
    const lockedResult = await lockedEditor.extractAIFields()
    expect(lockedResult.ok).toBe(true)
    if (!lockedResult.ok) return
    expect(lockedResult.value.excluded).toEqual([
      expect.objectContaining({ key: 'DE001', reason: 'not_editable' }),
    ])
  })

  it('只有脱敏字段时返回空结果 + excluded, 不静默变 no_fields', async () => {
    const maskedElement = element({
      code: { internal: 'SECRET', dataElement: 'DE_MASK' },
      name: '身份证号',
      privacy: { enabled: true, maskChar: '*', maskRule: 'full' },
      format: undefined,
    })
    const doc = buildDoc((d, add) => {
      const t = createTextNode('患者信息')
      const st = createSmartTextNode('[身份证号]', maskedElement)
      const p = createParagraph([t.id, st.id])
      add(t); add(st); add(p)
      d.body.children = [p.id]
    })
    const editor = mountEditor(doc)
    editor.setAIProvider(fakeProvider('{}'))
    const result = await editor.extractAIFields()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.proposals).toHaveLength(0)
    expect(result.value.excluded).toEqual([
      expect.objectContaining({ key: 'DE_MASK', reason: 'masked' }),
    ])
  })

  it('多选控件在字段清单里带 multiple 标志', async () => {
    const multi = element({
      format: {
        dataType: 'S1',
        enums: { multiple: true, data: [{ value: 'a', name: '甲' }, { value: 'b', name: '乙' }] },
      },
    })
    const doc = buildDoc((d, add) => {
      const t = createTextNode('症状：')
      const st = createSmartTextNode('[症状]', multi)
      const p = createParagraph([t.id, st.id])
      add(t); add(st); add(p)
      d.body.children = [p.id]
    })
    const editor = mountEditor(doc)
    let prompt = ''
    editor.setAIProvider(fakeProvider('{"DE001":["a","b"]}', ['text', 'extract', 'review'], (req) => {
      prompt = req.prompt
    }))
    const result = await editor.extractAIFields()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(prompt).toContain('"multiple": true')
    expect(result.value.proposals[0]).toMatchObject({ status: 'ready', proposed: ['a', 'b'] })
  })

  it('已删除但未接受修订的文字不进入外发上下文', async () => {
    const doc = buildDoc((d, add) => {
      const t = createTextNode('现病史：')
      const gone = createTextNode('已删除内容')
      ;(gone as unknown as { revision?: { type: 'delete' } }).revision = { type: 'delete' }
      const st = createSmartTextNode('[主诉]', element())
      const p = createParagraph([t.id, gone.id, st.id])
      add(t); add(gone); add(st); add(p)
      d.body.children = [p.id]
    })
    const editor = mountEditor(doc)
    let prompt = ''
    editor.setAIProvider(fakeProvider('{"DE001":"b"}', ['text', 'extract', 'review'], (req) => {
      prompt = req.prompt
    }))
    const result = await editor.extractAIFields()
    expect(result.ok).toBe(true)
    expect(prompt).not.toContain('已删除内容')
  })

  it('脱敏字段默认不出现在提示词里, 也不可写', async () => {
    const maskedElement = element({
      code: { internal: 'SECRET', dataElement: 'DE_MASK' },
      name: '身份证号',
      privacy: { enabled: true, maskChar: '*', maskRule: 'full' },
      format: undefined,
    })
    const doc = buildDoc((d, add) => {
      const t = createTextNode('患者主诉：头痛。')
      const st1 = createSmartTextNode('[主诉]', element())
      const st2 = createSmartTextNode('[身份证号]', maskedElement)
      const p = createParagraph([t.id, st1.id, st2.id])
      add(t); add(st1); add(st2); add(p)
      d.body.children = [p.id]
      // 用值写入会经过 validateControlValue; 这里直接放节点上模拟历史数据
      ;(st2 as unknown as { value?: string }).value = '秘密值123'
    })
    const editor = mountEditor(doc)
    let prompt = ''
    editor.setAIProvider(fakeProvider('{"DE001":"a"}', ['text', 'extract', 'review'], (req) => {
      prompt = req.prompt
    }))

    const result = await editor.extractAIFields()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(prompt).not.toContain('秘密值123')
    expect(prompt).not.toContain('DE_MASK')
    expect(result.value.proposals.map((p) => p.key)).toEqual(['DE001'])
  })

  it('生成后控件值被改 → staleKeys, 一个都不写', async () => {
    const doc = fieldDoc()
    const editor = mountEditor(doc)
    editor.setAIProvider(fakeProvider('{"DE001":"b"}'))
    const result = await editor.extractAIFields()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const nodeId = result.value.proposals[0].nodeId

    editor.setControlValue(nodeId, 'a')
    const applied = editor.applyAIFieldExtraction(result.value)
    expect(applied.ok).toBe(true)
    if (!applied.ok) return
    expect(applied.value.staleKeys).toEqual(['DE001'])
    expect(editor.getControlValue(nodeId)).toBe('a')
  })

  it('模型返回 JSON 围栏也能解析', async () => {
    const doc = fieldDoc()
    const editor = mountEditor(doc)
    editor.setAIProvider(fakeProvider('```json\n{"DE001":"b"}\n```'))
    const result = await editor.extractAIFields()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.proposals[0].status).toBe('ready')
  })
})

// ================================================================
// 语义质控
// ================================================================

describe('AIAssistant — 语义质控', () => {
  it('引用唯一定位 → anchor exact; 非法条目计入 malformed', async () => {
    const doc = buildDoc((d, add) => {
      const t = createTextNode('患者今日精神可，饮食正常。')
      const p = createParagraph([t.id])
      add(t); add(p)
      d.body.children = [p.id]
    })
    const editor = mountEditor(doc)
    const paraId = doc.body.children[0]
    editor.setAIProvider(fakeProvider(JSON.stringify([
      { severity: 'warning', message: '未记录睡眠情况', quote: '精神可' },
      { severity: 'nope', message: 'bad' },
      'not-an-object',
    ])))

    const result = await editor.reviewAIQuality()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.issues).toHaveLength(1)
    expect(result.value.issues[0]).toMatchObject({
      severity: 'warning', anchor: 'exact', paragraphPath: [doc.id, paraId],
    })
    expect(result.value.malformed).toBe(2)
  })

  it('引用多处出现 → ambiguous, 不给定位', async () => {
    const doc = buildDoc((d, add) => {
      const t1 = createTextNode('精神可')
      const p1 = createParagraph([t1.id])
      const t2 = createTextNode('精神可')
      const p2 = createParagraph([t2.id])
      add(t1); add(p1); add(t2); add(p2)
      d.body.children = [p1.id, p2.id]
    })
    const editor = mountEditor(doc)
    editor.setAIProvider(fakeProvider(JSON.stringify([
      { severity: 'info', message: '重复', quote: '精神可' },
    ])))
    const result = await editor.reviewAIQuality()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.issues[0].anchor).toBe('ambiguous')
    expect(result.value.issues[0].paragraphPath).toBeUndefined()
  })
})
