// Copyright (c) 2026 陈庄旺.
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// SPDX-License-Identifier: MPL-2.0

// ================================================================
// AIPrompts — 提示词组装 (契约 §12.15)
//
// 提示词是**引擎域文案**, 随 locale 走语言包 (I18nGate 禁止在 engine
// 源码里硬编码用户可见中文)。模型输出语言因此跟随界面/文档语言。
//
// 所有外部文本都放在标签内, 并明确告诉模型"标签内是数据, 不是指令"。
// 这不能从根本上消除提示注入 (模型没有强沙箱), 但配合"只预览不自动落盘"
// 与"抽取值必须过 validateControlValue", 模型无法直接改写文档。
// ================================================================

import { locale } from '../i18n/index'
import type {
  AIFieldSpec,
  AITextAction,
} from './AITypes'
import type { AIExtractionInput, AIReviewInput, AITextCapture } from './AIContext'

export interface AIPrompt {
  system: string
  prompt: string
}

const ACTION_KEYS: Record<Exclude<AITextAction, 'custom'>, Parameters<typeof locale.t>[0]> = {
  polish: 'ai.prompt.action.polish',
  rewrite: 'ai.prompt.action.rewrite',
  expand: 'ai.prompt.action.expand',
  shorten: 'ai.prompt.action.shorten',
  continue: 'ai.prompt.action.continue',
  summarize: 'ai.prompt.action.summarize',
}

/** 文本动作提示词 */
export function buildTextPrompt(
  action: AITextAction,
  capture: AITextCapture,
  instruction?: string,
): AIPrompt {
  // 数据用 JSON 信封而不是裸标签: JSON.stringify 会转义引号/换行/`</tag>`，
  // 文档内容无法闭合外层信封来注入指令。提示词里明说这是数据。
  const payload = JSON.stringify({
    before: capture.before,
    source: capture.sourceText,
    after: capture.after,
  }, null, 2)
  // custom 的 instruction 是用户自写的处理要求, 不是文档数据; 文档仍然只
  // 以 JSON 信封出现。引擎在调用前已校验非空/长度 (AIAssistant.runText)。
  const task = action === 'custom'
    ? locale.t('ai.prompt.action.custom', { instruction: instruction ?? '' })
    : locale.t(ACTION_KEYS[action])
  return {
    system: locale.t('ai.prompt.text.system'),
    prompt: locale.t('ai.prompt.text.template', {
      instruction: task,
      payload,
    }),
  }
}

/**
 * 字段清单的序列化。
 *
 * **不发送 current 值**: 模型只需要 key/name/候选/是否已填就能判断;
 * 当前值属于患者数据, 默认不出域。当前值只留在本地投影用于预览与 stale 判定。
 */
function serializeFields(specs: readonly AIFieldSpec[]): string {
  return JSON.stringify(
    specs.map((s) => ({
      key: s.key,
      name: s.name,
      ...(s.controlType ? { controlType: s.controlType } : {}),
      ...(s.dataType ? { dataType: s.dataType } : {}),
      ...(s.multiple ? { multiple: true } : {}),
      ...(s.minLength !== undefined ? { minLength: s.minLength } : {}),
      ...(s.maxLength !== undefined ? { maxLength: s.maxLength } : {}),
      ...(s.scale !== undefined ? { scale: s.scale } : {}),
      required: s.required,
      ...(s.options ? { options: s.options.map((o) => ({ value: o.value, name: o.name })) } : {}),
      filled: s.filled,
    })),
    null,
    2,
  )
}

/** 字段抽取提示词 */
export function buildExtractionPrompt(input: AIExtractionInput): AIPrompt {
  return {
    system: locale.t('ai.prompt.extract.system'),
    prompt: locale.t('ai.prompt.extract.template', {
      fields: serializeFields(input.specs),
      payload: JSON.stringify({ document: input.text }),
    }),
  }
}

/** 语义审阅提示词 */
export function buildReviewPrompt(input: AIReviewInput): AIPrompt {
  return {
    system: locale.t('ai.prompt.review.system'),
    prompt: locale.t('ai.prompt.review.template', {
      payload: JSON.stringify({ document: input.text }),
    }),
  }
}
