// Copyright (c) 2026 陈庄旺.
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// SPDX-License-Identifier: MPL-2.0

// ============================================================
// platform/ai — AI Provider 的应用侧配置
//
// 引擎只定义 AIProvider 接口, 不读环境变量、不触网 (契约 §12.15 / §28)。
// 端点/模型属于宿主应用, 只在这里读取:
//
//   VITE_AI_ENDPOINT   OpenAI 兼容端点基址或完整 chat/completions URL
//   VITE_AI_MODEL      模型名 (缺省 gpt-4o-mini)
//   VITE_AI_LABEL      可选; UI 显示名 (缺省 'OpenAI-compatible')
//   VITE_AI_MAX_TOKENS 可选; 输出上限
//   VITE_AI_TIMEOUT_MS 可选; 请求超时 (缺省 60000)
//
// 刻意**不读 VITE_AI_API_KEY**: Vite 会把 VITE_ 开头的值静态内联进前端
// 产物, 任何访问者都能从 bundle 里取出这个密钥。密钥由用户在对话框里按
// 会话输入 (sessionStorage), 或由同源代理保管。
//
// 未配置 endpoint → 返回 null, UI 显示"未配置 AI 服务"而不是假装可用。
// ============================================================

import { readAIKey } from './sessionKey'

export interface AIProviderConfig {
  /** 完整的 chat/completions URL */
  endpoint: string
  model: string
  label: string
  maxTokens?: number
  timeoutMs: number
  /** 是否会把内容送出本机 —— 外部 endpoint 恒为 true; 仅供 UI 披露 */
  network: boolean
  /** 端点是否指向本机 (localhost/127.0.0.1/::1) —— 仅用于展示 */
  local: boolean
  /** 运行时读取密钥 (每次请求现读; 不落构建产物) */
  getApiKey: () => string
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function num(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : NaN
  return Number.isFinite(n) ? n : undefined
}

/**
 * 端点归一化:
 *   https://api.example.com            → .../v1/chat/completions
 *   https://api.example.com/v1         → .../v1/chat/completions
 *   https://api.example.com/v1/chat/completions → 原样
 *   http://localhost:11434/v1          → .../v1/chat/completions (Ollama)
 */
export function normalizeAIEndpoint(raw: string): string {
  let endpoint = raw.trim()
  if (!endpoint) return ''
  endpoint = endpoint.replace(/\/+$/, '')
  if (/\/chat\/completions$/i.test(endpoint)) return endpoint
  if (/\/v\d+$/i.test(endpoint)) return `${endpoint}/chat/completions`
  return `${endpoint}/v1/chat/completions`
}

/** 读取应用侧 AI 配置; 未配置端点返回 null */
export function readAIProviderConfig(): AIProviderConfig | null {
  const env = import.meta.env
  const endpoint = normalizeAIEndpoint(str(env.VITE_AI_ENDPOINT))
  if (!endpoint) return null

  const model = str(env.VITE_AI_MODEL) || 'gpt-4o-mini'
  const label = str(env.VITE_AI_LABEL) || 'OpenAI-compatible'
  const maxTokens = num(env.VITE_AI_MAX_TOKENS)
  const timeoutMs = num(env.VITE_AI_TIMEOUT_MS) ?? 60000

  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(endpoint)
  return {
    endpoint,
    model,
    label,
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    timeoutMs,
    // 任何 HTTP 端点都意味着内容离开本进程: network 如实为 true。
    // isLocal 只用于 UI 区分"本机模型"的展示, 不改变披露义务。
    network: true,
    local: isLocal,
    // 每次请求现读: 用户可以在对话框里中途补/清密钥, 不必重建 Editor/Provider
    getApiKey: readAIKey,
  }
}
