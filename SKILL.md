---
name: codex-opensource-provider
description: 配置 Codex Desktop 通过代理连接本地/远程推理模型（vLLM、xiaomimimo）。支持 Qwen3/3.5/3.6、DeepSeek-R1、Kimi K2、mimo-v2.5 等多厂商推理模型。实现 Responses API ↔ Chat Completions 协议转换，自动分离思考过程与最终回答。触发词：codex local model, codex 本地模型, codex 代理, codex proxy, codex 多模型, codex 推理模型, codex 更换模型, codex qwen, codex deepseek, codex kimi, codex mimo, codex 配置, codex 错误解决, codex stream disconnected, codex unexpected role, 开源推理模型.
---

# Codex Open-Source Provider（推理模型代理网关）

## 概述

配置 Codex Desktop 通过轻量 Node.js 代理连接推理服务（vLLM/xiaomimimo）。代理完成 **Responses API → Chat Completions** 协议转换。

**支持模型：**
- **mimo-v2.5** — 小米大模型，支持 100 万上下文，自动分离思考与回答
- **Qwen3/3.5/3.6** — 阿里巴巴 MoE 架构，思考模式默认开启
- **DeepSeek-R1 系列** — `reasoning` + `content` 双字段输出
- **Kimi K2 Thinking** — Moonshot AI 深度推理模型
- **GPT-OSS-120B** — OpenAI 开源推理模型

## 架构

```
Codex Desktop (Responses API)  →  codex-proxy.js (:8088)  →  上游 API (Chat Completions)
                                         ↓
                              模型名映射 (gpt-5.4 → mimo-v2.5)
                              思考/回答分离 (reasoning_content vs content)
```

### 多后端路由

代理按模型名称自动选择后端：

| 模型名 | 匹配规则 | 上游后端 |
|--------|----------|----------|
| `mimo-v2.5` / `gpt-5.4` / `gpt-5.5` | 含 `mimo` 或在 MODEL_MAP 中 | xiaomimimo API (HTTPS) |
| `Qwen/*` / `deepseek-*` / `kimi-*` | 默认 | vLLM (HTTP) |

### 模型名映射

Codex Desktop 发送 `gpt-5.4`，代理自动映射到 `mimo-v2.5`：

```javascript
const MODEL_MAP = {
    'gpt-5.4':      'mimo-v2.5',
    'gpt-5.4-mini': 'mimo-v2.5',
    'gpt-5.5':      'mimo-v2.5',
    'gpt-5.5-mini': 'mimo-v2.5',
};
```

### 思考/回答分离

代理自动分离 `reasoning_content`（思考过程）和 `content`（最终回答）：
- 只有 `content` 会作为输出文本发送给 Codex Desktop
- 如果 `content` 为空（如 mimo-v2.5 当前行为），降级使用 `reasoning_content`

## 快速部署（Windows）

### 1. 部署代理脚本

```powershell
# 复制到 D:\codex\
mkdir D:\codex -Force
# 将 scripts/codex-proxy.js 复制到 D:\codex\codex-proxy.js

# 启动代理（端口 8088）
MIMO_API_KEY="你的API密钥" PROXY_PORT=8088 pm2 start D:\codex\codex-proxy.js --name codex-proxy --cwd D:\codex
pm2 save
```

### 2. 配置 CC Switch

在 CC Switch 中添加自定义 Codex provider：
- 名称：`mimo-v2.5`
- API 请求地址：`http://localhost:8088/v1`
- 模型名：`mimo-v2.5`

### 3. 验证

```powershell
# 测试代理
Invoke-RestMethod -Uri "http://localhost:8088/v1/responses" -Method POST `
  -Body '{"input":[{"type":"message","role":"user","content":[{"type":"input_text","text":"hi"}]}],"model":"mimo-v2.5","max_output_tokens":50}' `
  -ContentType "application/json"
```

## 环境变量

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `PROXY_PORT` | `8001` | 代理监听端口 |
| `VLLM_URL` | `http://10.0.83.100:8000` | vLLM 服务地址 |
| `MIMO_API_KEY` | 内置 key | xiaomimimo API 密钥 |

## 故障排除

| 症状 | 原因 | 修复 |
|------|------|------|
| `{"detail":"Not Found"}` | 端口被其他服务占用 | 换一个端口（如 8088） |
| Reconnecting... | 代理未发送 `response.completed` | 确保终止事件是 `response.completed` |
| `model=gpt-5.4` 走了 vLLM | MODEL_MAP 未配置 | 检查 MODEL_MAP 是否包含 gpt-5.4 |
| content 为空 | 模型只输出 reasoning | 代理自动降级使用 reasoning |
| stream disconnected | 代理在发完事件前关闭连接 | 确保 `proxyRes.on('end')` 先发完成事件再 `res.end()` |

## 资源

- `scripts/codex-proxy.js` — 代理网关脚本（支持多后端路由 + 思考分离）
- `references/deployment-guide.md` — 详细部署指南
