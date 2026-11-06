// Copyright (c) 2026 陈庄旺.
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// SPDX-License-Identifier: MPL-2.0

// ============================================================
// 应用侧 AI Provider — 配置 / OpenAI 兼容请求 / SSE / 同意记录
//
// 引擎不触网 (契约 §12.15 / §28); 网络行为全部在这里锁住:
// 端点归一化、Authorization、非 2xx、SSE 增量、[DONE]、非 SSE 回退。
// ============================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  normalizeAIEndpoint,
  readAIProviderConfig,
} from '../config'
import { OpenAICompatibleProvider } from '../openAICompatibleProvider'
import { createConfiguredAIProvider } from '../index'
import { hasAIConsent, grantAIConsent, revokeAIConsent } from '../consent'
import { storeAIKey, clearAIKey } from '../sessionKey'
import type { AIProviderConfig } from '../config'

function config(overrides: Partial<AIProviderConfig> = {}): AIProviderConfig {
  return {
    endpoint: 'https://api.example.com/v1/chat/completions',
    model: 'test-model',
    label: 'Test',
    timeoutMs: 5000,
    network: true,
    local: false,
    getApiKey: () => 'test-key',
    ...overrides,
  }
}

function jsonResponse(payload: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  } as unknown as Response
}

function sseResponse(chunks: string[]): Response {
  let i = 0
  const reader = {
    read: async () => i < chunks.length
      ? { done: false as const, value: new TextEncoder().encode(chunks[i++]) }
      : { done: true as const, value: undefined },
  }
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'text/event-stream' },
    body: { getReader: () => reader },
  } as unknown as Response
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  localStorage.clear()
  sessionStorage.clear()
  clearAIKey()
})

describe('normalizeAIEndpoint', () => {
  it('基址 / v1 / 完整 URL 三种形态都归一化到 chat/completions', () => {
    expect(normalizeAIEndpoint('https://api.example.com')).toBe('https://api.example.com/v1/chat/completions')
    expect(normalizeAIEndpoint('https://api.example.com/v1/')).toBe('https://api.example.com/v1/chat/completions')
    expect(normalizeAIEndpoint('https://api.example.com/v1/chat/completions')).toBe(
      'https://api.example.com/v1/chat/completions',
    )
    expect(normalizeAIEndpoint('http://localhost:11434/v1')).toBe(
      'http://localhost:11434/v1/chat/completions',
    )
  })
})

describe('readAIProviderConfig', () => {
  it('未配置端点 → null', () => {
    vi.stubEnv('VITE_AI_ENDPOINT', '')
    expect(readAIProviderConfig()).toBeNull()
  })

  it('配置端点 / 模型 / 本地标记; 密钥在运行时按会话读取', () => {
    vi.stubEnv('VITE_AI_ENDPOINT', 'http://localhost:11434/v1')
    vi.stubEnv('VITE_AI_MODEL', 'qwen')
    storeAIKey('runtime-key')
    const cfg = readAIProviderConfig()
    expect(cfg).toMatchObject({
      endpoint: 'http://localhost:11434/v1/chat/completions',
      model: 'qwen',
      network: true,
      local: true,
    })
    expect(cfg?.getApiKey()).toBe('runtime-key')
    const provider = createConfiguredAIProvider()
    expect(provider?.info().id).toBe('openai-compatible:localhost:11434:qwen')
    expect(provider?.info().endpoint).toBe('http://localhost:11434/v1/chat/completions')
  })

  it('build-time env 不含密钥; 换 endpoint host 会换 provider id (同意随之失效)', () => {
    vi.stubEnv('VITE_AI_ENDPOINT', 'https://api.example.com/v1')
    expect(readAIProviderConfig()?.getApiKey()).toBe('')
    const a = new OpenAICompatibleProvider(config())
    const b = new OpenAICompatibleProvider(config({ endpoint: 'https://other.example.com/v1/chat/completions' }))
    expect(a.info().id).not.toBe(b.info().id)
  })
})

describe('OpenAICompatibleProvider.complete', () => {
  it('发送 system/user 消息与 Bearer 头, 解析 choices[0].message.content', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({
      choices: [{ message: { content: '润色结果' } }],
    }))
    vi.stubGlobal('fetch', fetchMock)

    const provider = new OpenAICompatibleProvider(config())
    const result = await provider.complete({ system: 'sys', prompt: 'user' })
    expect(result.text).toBe('润色结果')

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.example.com/v1/chat/completions')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer test-key')
    expect(JSON.parse(String(init.body))).toMatchObject({
      model: 'test-model',
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'user' },
      ],
      stream: false,
    })
  })

  it('非 2xx 抛出截断后的错误', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false,
      status: 401,
      text: async () => 'unauthorized: bad key',
    })))
    const provider = new OpenAICompatibleProvider(config())
    await expect(provider.complete({ system: 's', prompt: 'p' })).rejects.toThrow('AI HTTP 401')
  })
})

describe('OpenAICompatibleProvider.stream', () => {
  it('按 SSE data 行逐块产出, [DONE] 不产出内容', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse([
      'data: {"choices":[{"delta":{"content":"第一"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"第二"}}]}\n\n',
      'data: [DONE]\n\n',
    ])))
    const provider = new OpenAICompatibleProvider(config())
    const chunks: string[] = []
    for await (const chunk of provider.stream({ system: 's', prompt: 'p' })) chunks.push(chunk)
    expect(chunks).toEqual(['第一', '第二'])
  })

  it('跨 chunk 截断的 data 行也能拼接解析', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse([
      'data: {"choices":[{"delta":{"content":"跨',
      '块"}}]}\n\n',
    ])))
    const provider = new OpenAICompatibleProvider(config())
    const chunks: string[] = []
    for await (const chunk of provider.stream({ system: 's', prompt: 'p' })) chunks.push(chunk)
    expect(chunks).toEqual(['跨块'])
  })

  it('服务端不回 SSE → 退化为一次性 JSON 响应', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      choices: [{ message: { content: '一次性' } }],
    })))
    const provider = new OpenAICompatibleProvider(config())
    const chunks: string[] = []
    for await (const chunk of provider.stream({ system: 's', prompt: 'p' })) chunks.push(chunk)
    expect(chunks).toEqual(['一次性'])
  })
})

describe('AI consent', () => {
  it('按 provider id 记录 / 撤销; 不同 provider 不共享', () => {
    expect(hasAIConsent('a')).toBe(false)
    grantAIConsent('a')
    expect(hasAIConsent('a')).toBe(true)
    expect(hasAIConsent('b')).toBe(false)
    revokeAIConsent()
    expect(hasAIConsent('a')).toBe(false)
  })

  it('脏数据不视为同意', () => {
    sessionStorage.setItem('emr.ai.consent.v2', '{not-json')
    expect(hasAIConsent('a')).toBe(false)
  })
})
