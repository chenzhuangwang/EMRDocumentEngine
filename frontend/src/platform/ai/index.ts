// Copyright (c) 2026 陈庄旺.
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// SPDX-License-Identifier: MPL-2.0

// ============================================================
// platform/ai — 应用侧 AI 接入入口
//
// 引擎只认 AIProvider 接口; 应用在这里按环境变量构造具体实现。
// 未配置端点 → null, 编辑器会如实显示"未配置 AI 服务"。
// ============================================================

import type { AIProvider } from '@emrde/document-engine'
import { readAIProviderConfig } from './config'
import { OpenAICompatibleProvider } from './openAICompatibleProvider'

export { normalizeAIEndpoint, readAIProviderConfig } from './config'
export type { AIProviderConfig } from './config'
export { OpenAICompatibleProvider } from './openAICompatibleProvider'
export { hasAIConsent, grantAIConsent, revokeAIConsent } from './consent'
export { readAIKey, storeAIKey, clearAIKey } from './sessionKey'

/** 按环境变量创建 Provider; 未配置返回 null */
export function createConfiguredAIProvider(): AIProvider | null {
  const config = readAIProviderConfig()
  return config ? new OpenAICompatibleProvider(config) : null
}
