// Copyright (c) 2026 陈庄旺.
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// SPDX-License-Identifier: MPL-2.0

// ============================================================
// platform/ai/sessionKey — 运行时 AI 密钥 (只存在当前标签页会话)
//
// 为什么不用 VITE_AI_API_KEY: Vite 会把 VITE_ 开头的环境变量**静态内联**
// 进前端产物, 等于把同一个密钥发给每个访问者。密钥只能:
//   1. 由用户在运行时输入 (本文件的 sessionStorage), 或
//   2. 由同源代理保管 (前端根本拿不到)。
//
// sessionStorage 随标签页关闭而消失; 内存副本兜住隐私模式下存储不可用。
// 这里**不做**加密/持久化 —— 持久化密钥需要的是代理, 不是更好的客户端加密。
// ============================================================

const STORAGE_KEY = 'emr.ai.key.v1'

/** 内存副本: sessionStorage 被禁用时的会话内兜底 */
let memoryKey = ''

/** 读取当前会话的密钥 (无则空串) */
export function readAIKey(): string {
  try {
    return sessionStorage.getItem(STORAGE_KEY) ?? memoryKey
  } catch {
    return memoryKey
  }
}

/** 写入/清除当前会话的密钥 (空串 = 清除) */
export function storeAIKey(key: string): void {
  memoryKey = key
  try {
    if (key) sessionStorage.setItem(STORAGE_KEY, key)
    else sessionStorage.removeItem(STORAGE_KEY)
  } catch {
    /* 静默: 内存副本仍然可用 */
  }
}

/** 清除当前会话的密钥 */
export function clearAIKey(): void {
  storeAIKey('')
}
