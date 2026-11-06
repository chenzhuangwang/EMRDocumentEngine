// Copyright (c) 2026 陈庄旺.
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// SPDX-License-Identifier: MPL-2.0

// ============================================================
// platform/ai/OpenAICompatibleProvider — 应用侧 Provider 实现
//
// 引擎定义 AIProvider, 由本文件把请求变成 OpenAI 兼容的
// /chat/completions 调用 (OpenAI / DeepSeek / Moonshot / Ollama 等)。
// 引擎不触网 (契约 §28); 网络、密钥、超时全部留在应用层。
//
// 安全边界:
//   - 不重试: 重试会把同一段病历再次外发;
//   - 不记录请求/响应正文 (日志只留状态与长度);
//   - 错误信息截断, 避免把长响应或密钥回显到 UI。
// ============================================================

import type {
  AICompletionRequest,
  AICompletionResult,
  AIProvider,
  AIProviderInfo,
} from '@emrde/document-engine'
import type { AIProviderConfig } from './config'

/** 从 OpenAI 兼容响应里取文本 (content 可能是 string 或分段数组) */
function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  let out = ''
  for (const part of content) {
    if (typeof part === 'string') out += part
    else if (part && typeof part === 'object') {
      const text = (part as { text?: unknown }).text
      if (typeof text === 'string') out += text
    }
  }
  return out
}

function responseText(data: unknown): string {
  const obj = data as {
    choices?: Array<{ message?: { content?: unknown }; delta?: { content?: unknown } }>
    message?: { content?: unknown }
  } | null
  if (!obj) return ''
  const choice = obj.choices?.[0]
  return contentText(choice?.message?.content)
    || contentText(choice?.delta?.content)
    || contentText(obj.message?.content)
}
export class OpenAICompatibleProvider implements AIProvider {
  constructor(private readonly config: AIProviderConfig) {}

  /** 端点 host —— 进入 provider id / 同意键, 换端点必须重新同意 */
  private host(): string {
    try {
      return new URL(this.config.endpoint).host
    } catch {
      return this.config.endpoint
    }
  }

  info(): AIProviderInfo {
    const host = this.host()
    return {
      id: `openai-compatible:${host}:${this.config.model}`,
      label: `${this.config.label} (${this.config.model})`,
      // 任何 HTTP 端点都意味着内容离开本进程; 披露义务不因 localhost 而免除
      network: true,
      capabilities: ['text', 'extract', 'review'],
      endpoint: this.config.endpoint,
    }
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    }
    const key = this.config.getApiKey()
    if (key) headers.Authorization = `Bearer ${key}`
    return headers
  }

  private body(request: AICompletionRequest, stream: boolean): Record<string, unknown> {
    const maxTokens = request.maxTokens ?? this.config.maxTokens
    return {
      model: this.config.model,
      messages: [
        { role: 'system', content: request.system },
        { role: 'user', content: request.prompt },
      ],
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
      stream,
    }
  }

  /** 合并外部取消信号与超时信号; cleanup 必须成对调用 */
  private withTimeout(external?: AbortSignal): { signal: AbortSignal; cleanup: () => void } {
    const ctrl = new AbortController()
    const onAbort = () => ctrl.abort()
    if (external) {
      if (external.aborted) ctrl.abort()
      else external.addEventListener('abort', onAbort, { once: true })
    }
    const timer = setTimeout(() => ctrl.abort(), this.config.timeoutMs)
    return {
      signal: ctrl.signal,
      cleanup: () => {
        clearTimeout(timer)
        external?.removeEventListener('abort', onAbort)
      },
    }
  }

  async complete(request: AICompletionRequest): Promise<AICompletionResult> {
    const { signal, cleanup } = this.withTimeout(request.signal)
    try {
      const res = await fetch(this.config.endpoint, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(this.body(request, false)),
        signal,
      })
      if (!res.ok) {
        // 只带状态码: 不把响应正文 (可能回显请求内容/包含供应商诊断) 带进 UI/日志
        await res.text().catch(() => '')
        throw new Error(`AI HTTP ${res.status}`)
      }
      const data: unknown = await res.json()
      const text = responseText(data)
      if (!text) throw new Error('AI response did not contain text')
      return { text }
    } finally {
      cleanup()
    }
  }

  async *stream(request: AICompletionRequest): AsyncIterable<string> {
    const { signal, cleanup } = this.withTimeout(request.signal)
    try {
      const res = await fetch(this.config.endpoint, {
        method: 'POST',
        headers: { ...this.headers(), Accept: 'text/event-stream' },
        body: JSON.stringify(this.body(request, true)),
        signal,
      })
      if (!res.ok) {
        // 只带状态码: 不把响应正文 (可能回显请求内容/包含供应商诊断) 带进 UI/日志
        await res.text().catch(() => '')
        throw new Error(`AI HTTP ${res.status}`)
      }

      const contentType = res.headers.get('content-type') ?? ''
      // 服务端没按 SSE 回: 当成一次性 JSON 响应, 仍交给上层统一处理
      if (!res.body || !contentType.includes('text/event-stream')) {
        const data: unknown = await res.json()
        const text = responseText(data)
        if (text) yield text
        return
      }

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''

      const emitLine = (line: string): string | null => {
        const trimmed = line.trim()
        if (!trimmed.startsWith('data:')) return null
        const payload = trimmed.slice(5).trim()
        if (!payload || payload === '[DONE]') return null
        try {
          return responseText(JSON.parse(payload))
        } catch {
          return null
        }
      }

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          const delta = emitLine(line)
          if (delta) yield delta
        }
      }
      buffer += decoder.decode()
      for (const line of buffer.split('\n')) {
        const delta = emitLine(line)
        if (delta) yield delta
      }
    } finally {
      cleanup()
    }
  }
}
