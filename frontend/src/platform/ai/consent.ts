// Copyright (c) 2026 陈庄旺.
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// SPDX-License-Identifier: MPL-2.0

// ============================================================
// platform/ai/consent — AI 外发内容的应用侧告知记录
//
// 引擎不存任何"用户是否同意"状态 (它不是文档事实, 也不是引擎状态)。
// 首次把内容发往 AI 服务前, UI 必须明确告知并取得同意; 这里只记住
// "这个 provider id 已被同意过", 不记录内容、不记录密钥。
//
// 作用域 = **当前标签页会话** (sessionStorage): 关闭标签页即失效, 下次
// 打开重新告知。provider id 含端点 host (见 OpenAICompatibleProvider),
// 换端点 = 换目的地 = 必须重新同意。
// ============================================================

const STORAGE_KEY = 'emr.ai.consent.v2'

interface ConsentRecord {
  providerId: string
  at: number
}

function read(): ConsentRecord | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    const rec = parsed as { providerId?: unknown; at?: unknown }
    if (typeof rec.providerId !== 'string') return null
    return {
      providerId: rec.providerId,
      at: typeof rec.at === 'number' ? rec.at : 0,
    }
  } catch {
    return null
  }
}

/** 是否已对该 Provider 同意过外发 */
export function hasAIConsent(providerId: string): boolean {
  return read()?.providerId === providerId
}

/** 记住同意; localStorage 不可用时静默 —— 本次会话仍可继续, 下次会再问 */
export function grantAIConsent(providerId: string): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ providerId, at: Date.now() }))
  } catch {
    /* 静默: 持久化失败不影响本次会话 */
  }
}

/** 撤销同意 (切换 Provider 或用户主动清除时调用) */
export function revokeAIConsent(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY)
  } catch {
    /* 静默 */
  }
}
