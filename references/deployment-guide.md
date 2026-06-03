# Codex Desktop 配置推理模型完整指南

## 架构概览

```
Codex Desktop (Responses API)
       ↕ POST /v1/responses
  codex-proxy.js (localhost:8088)
       ↕ POST /v1/chat/completions (SSE streaming)
  ┌─────────────────────────────────────┐
  │  xiaomimimo API (mimo-v2.5)         │ ← 模型名映射 gpt-5.4 → mimo-v2.5
  │  vLLM (Qwen/DeepSeek/Kimi/GPT-OSS) │ ← 直接使用模型名
  └─────────────────────────────────────┘
```

**核心功能：**
- **协议转换**：Responses API ↔ Chat Completions
- **多后端路由**：按模型名自动选择 xiaomimimo 或 vLLM
- **模型名映射**：`gpt-5.4` → `mimo-v2.5`（Codex Desktop 兼容）
- **思考/回答分离**：自动分离 `reasoning_content` 和 `content`
- **100 万上下文**：mimo-v2.5 支持超长上下文

---

## 步骤 1：部署代理脚本

### 创建代理文件

将 `scripts/codex-proxy.js` 复制到目标路径（如 `D:\codex\codex-proxy.js`）。

### 启动代理

```powershell
# 设置环境变量
$env:MIMO_API_KEY = "你的xiaomimimo API密钥"
$env:PROXY_PORT = "8088"

# 启动代理
pm2 start D:\codex\codex-proxy.js --name codex-proxy --cwd D:\codex
pm2 save
```

### 验证代理运行

```powershell
pm2 list
pm2 logs codex-proxy --lines 20 --nostream
```

### 环境变量配置

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `PROXY_PORT` | `8001` | 代理监听端口 |
| `VLLM_URL` | `http://10.0.83.100:8000` | vLLM 服务地址 |
| `MIMO_API_KEY` | 内置 key | xiaomimimo API 密钥 |

```powershell
# 用自定义配置重启
$env:PROXY_PORT = "8088"
$env:MIMO_API_KEY = "你的密钥"
pm2 restart codex-proxy --update-env
```

---

## 步骤 2：验证代理功能

```powershell
# 测试 mimo-v2.5
$body = '{"input":[{"type":"message","role":"user","content":[{"type":"input_text","text":"你好"}]}],"model":"mimo-v2.5","max_output_tokens":100}'
Invoke-RestMethod -Uri "http://localhost:8088/v1/responses" -Method POST -Body $body -ContentType "application/json"

# 测试 gpt-5.4 映射（应该自动映射到 mimo-v2.5）
$body = '{"input":[{"type":"message","role":"user","content":[{"type":"input_text","text":"1+1=?"}]}],"model":"gpt-5.4","max_output_tokens":50}'
Invoke-RestMethod -Uri "http://localhost:8088/v1/responses" -Method POST -Body $body -ContentType "application/json"
```

日志应显示：`ROUTE: gpt-5.4 -> mimo-v2.5 family=mimo backend=https://token-plan-sgp.xiaomimimo.com/v1/chat/completions`

---

## 步骤 3：配置 CC Switch

1. 打开 CC Switch → Codex 标签页
2. 添加自定义 provider：
   - **名称：** `mimo-v2.5`
   - **API 请求地址：** `http://localhost:8088/v1`
   - **模型名：** `mimo-v2.5`
3. 选择此 provider 作为当前 provider
4. 打开 Codex Desktop，提问测试

---

## 步骤 4：管理代理

```powershell
# 重启
pm2 restart codex-proxy

# 停止
pm2 stop codex-proxy

# 查看日志
pm2 logs codex-proxy

# 开机自启
pm2 startup  # 按提示执行生成的命令
pm2 save
```

---

## 故障排除

| 症状 | 原因 | 修复 |
|------|------|------|
| `{"detail":"Not Found"}` | 端口被其他服务占用 | 换端口（如 8088） |
| Reconnecting... | 未发送 `response.completed` | 确保终止事件正确 |
| 模型说自己是 GPT-4 | mimo-v2.5 训练数据包含 OpenAI 内容 | 模型自身行为，不影响使用 |
| content 为空 | 模型只输出 reasoning | 代理自动降级使用 reasoning |
| stream disconnected | 连接提前关闭 | 确保先发完成事件再 `res.end()` |
| MIMO_API_KEY 无效 | 环境变量被覆盖 | 用 `pm2 env 0` 检查，重启时设置 |

---

## 模型推荐

| 场景 | 推荐模型 | 原因 |
|------|----------|------|
| **通用对话** | mimo-v2.5 | 100 万上下文，推理能力强 |
| **代码生成** | Qwen3.6-35B-A3B-FP8 | 速度快，关闭 thinking 后输出干净 |
| **深度推理** | DeepSeek-R1-Distill-Qwen-1.5B | 蒸馏自 R1-0528 |
| **Agent/规划** | Kimi K2 Thinking | 256K 上下文 |
