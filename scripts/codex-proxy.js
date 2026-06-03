import http from 'http';
import https from 'https';
import { URL } from 'url';

// ── Configuration ───────────────────────────────────────────────────────────
const PORT = parseInt(process.env.PROXY_PORT || '8001', 10);

// 多后端路由：按 model 名称匹配，转发到不同的上游 API
// 优先级：数组顺序，第一个 match(model) 返回 true 的后端被使用
// Codex Desktop 发送 gpt-5.4，需要映射到实际模型
const MODEL_MAP = {
    'gpt-5.4':        'mimo-v2.5',
    'gpt-5.4-mini':   'mimo-v2.5',
    'gpt-5.5':        'mimo-v2.5',
    'gpt-5.5-mini':   'mimo-v2.5',
};

const PROVIDERS = [
    {
        // xiaomimimo mimo-v2.5
        match: (model) => {
            const m = MODEL_MAP[model] || model;
            return m.toLowerCase().includes('mimo');
        },
        rewrite: (model) => MODEL_MAP[model] || model,
        url:   'https://token-plan-sgp.xiaomimimo.com/v1/chat/completions',
        apiKey: process.env.MIMO_API_KEY || 'tp-s631qgw92ehf2w74hudd5etx5a0frgm8g74vowzxnnisuzh7',
        useHttps: true,
    },
    {
        // 默认：本地 vLLM
        match: () => true,
        rewrite: (model) => model,
        url:   process.env.VLLM_URL
            ? process.env.VLLM_URL.replace(/\/$/, '') + '/v1/chat/completions'
            : 'http://10.0.83.100:8000/v1/chat/completions',
        apiKey: 'empty',
        useHttps: false,
    },
];

function resolveBackend(model) {
    for (const p of PROVIDERS) {
        if (p.match(model)) return p;
    }
    return PROVIDERS[PROVIDERS.length - 1];
}

// ── Model family detection ──────────────────────────────────────────────────
function detectModelFamily(modelName) {
    const name = (modelName || '').toLowerCase();
    if (name.includes('qwen'))   return 'qwen';
    if (name.includes('deepseek')) return 'deepseek';
    if (name.includes('kimi'))   return 'kimi';
    if (name.includes('gpt-oss')) return 'gpt-oss';
    if (name.includes('mimo'))   return 'mimo';
    return 'generic';
}

// ── Helpers ─────────────────────────────────────────────────────────────────
function log(msg) {
    console.log(`[${new Date().toISOString()}] ${msg}`);
}

function generateId(prefix) {
    return prefix + '_' + Math.random().toString(36).substring(2, 15);
}

function buildSSEResponse(proxyRes, reqId, res, model, itemId, respId) {
    let buf     = '';
    let textBuf     = '';   // 最终输出给用户的文本
    let reasoningBuf = '';  // 思考过程（不显示）
    let contentBuf    = ''; // 真实回答

    function sendSSE(data) {
        res.write(`data: ${JSON.stringify(data)}\n\n`);
    }

    // === Send Responses API init events ===
    sendSSE({
        type: 'response.created',
        response: { id: respId, object: 'response',
                    created_at: Math.floor(Date.now()/1000),
                    status: 'in_progress', model, output: [] }
    });
    sendSSE({ type: 'response.output_item.added', output_index: 0,
               item: { type: 'message', role: 'assistant',
                       content: [], status: 'in_progress', id: itemId } });
    sendSSE({ type: 'response.content_part.added', output_index: 0,
               part: { type: 'output_text', text: '' } });

    // === Stream upstream SSE → Responses API SSE ===
    proxyRes.on('data', chunk => {
        buf += chunk.toString('utf-8');
        const parts = buf.split('\n\n');
        buf = parts.pop() || '';

        for (const part of parts) {
            if (!part.trim()) continue;
            for (const line of part.split('\n')) {
                if (!line.startsWith('data: ')) continue;
                const ds = line.slice(6).trim();
                if (ds === '[DONE]') continue;

                try {
                    const d = JSON.parse(ds);
                    if (!d.choices || !d.choices[0]) continue;
                    const delta = d.choices[0].delta;
                    if (!delta) continue;

                    // 分离思考过程与真实回答
                    //   delta.content           — 标准 OpenAI / vLLM 真实回答
                    //   delta.reasoning         — vLLM 推理模式（思考过程）
                    //   delta.reasoning_content — xiaomimimo 推理（思考过程）
                    if (delta.content) {
                        contentBuf += delta.content;
                        // 实时推送真实回答
                        sendSSE({
                            type: 'response.output_text.delta',
                            output_index: 0, item_id: itemId, delta: delta.content
                        });
                    }
                    if (delta.reasoning)         reasoningBuf += delta.reasoning;
                    if (delta.reasoning_content) reasoningBuf += delta.reasoning_content;
                } catch (_) {}
            }
        }
    });

    // === Stream end → send Responses API termination events ===
    proxyRes.on('end', () => {
        // 如果 content 为空（模型把所有输出放在 reasoning 里），降级用 reasoning
        if (!contentBuf && reasoningBuf) {
            contentBuf = reasoningBuf;
            log(`${reqId} content为空, 使用reasoning作为输出`);
        }
        textBuf = contentBuf;
        log(`${reqId} <- 200 (${textBuf.length} chars, reasoning: ${reasoningBuf.length})`);

        sendSSE({ type: 'response.content_part.done', output_index: 0, item_id: itemId,
                   part: { type: 'output_text', text: textBuf } });
        sendSSE({ type: 'response.output_item.done', output_index: 0,
               item: { type: 'message', role: 'assistant',
                       content: [{ type: 'output_text', text: textBuf }],
                       status: 'completed', id: itemId } });
        sendSSE({ type: 'response.completed',
                   response: { id: respId, status: 'completed', output: [] } });
        res.end();
    });
}

// ── Server ──────────────────────────────────────────────────────────────────
const server = http.createServer((req, res) => {
    const url   = new URL(req.url, `http://localhost:${PORT}`);
    const path  = url.pathname;
    const reqId = generateId('req');

    log(`${reqId} -> ${req.method} ${path}`);

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

    // 支持 /v1/models（返回可用模型列表）
    if (path === '/v1/models' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
            object: 'list',
            data: [
                { id: 'Qwen/Qwen3.6-35B-A3B-FP8', object: 'model' },
                { id: 'mimo-v2.5', object: 'model' },
                { id: 'deepseek-ai/DeepSeek-R1-Distill-Qwen-1.5B', object: 'model' },
            ]
        }));
        return;
    }

    if (path !== '/v1/responses') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not found' }));
        return;
    }

    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
        try {
            const codexReq = JSON.parse(body);

            // ── Step 1: Convert Responses API input → Chat Completions messages ──
            const messages = [];
            const input = codexReq.input;
            log(`${reqId} INPUT: ${Array.isArray(input) ? input.length + ' items' : typeof input}`);

            const roleMap = { developer: 'system', user: 'user', assistant: 'assistant', system: 'system' };
            if (Array.isArray(input)) {
                for (const item of input) {
                    if (item.type === 'message' && Array.isArray(item.content)) {
                        let text = '';
                        for (const c of item.content) {
                            if (c.type === 'input_text')  text += c.text;
                            if (c.type === 'output_text') text += c.text;
                        }
                        if (text) messages.push({ role: roleMap[item.role] || item.role, content: text });
                    }
                }
            } else if (typeof input === 'string') {
                messages.push({ role: 'user', content: input });
            }
            if (codexReq.system_prompt) messages.unshift({ role: 'system', content: codexReq.system_prompt });

            const rawModel = codexReq.model || 'mimo-v2.5';

            // ── Step 2: 选择后端（先用原始模型名匹配）──
            const backend = resolveBackend(rawModel);
            const model = backend.rewrite(rawModel);
            const family = detectModelFamily(model);

            // ── Step 3: Build upstream request body ──
            const upstreamBody = {
                model, messages,
                max_tokens:   codexReq.max_output_tokens || 16384,
                stream:       true,
                temperature:  codexReq.temperature || 0.7
            };

            // mimo-v2.5: 开启 100 万上下文 + 高推理强度
            if (family === 'mimo') {
                upstreamBody.max_tokens = codexReq.max_output_tokens || 16384;
            }

            // ── Step 4: Per-model thinking control ──
            let thinkingEnabled = true;
            if (family === 'qwen') {
                const thinking = codexReq.thinking !== undefined ? codexReq.thinking : false;
                if (!thinking) {
                    upstreamBody.chat_template_kwargs = { enable_thinking: false };
                    thinkingEnabled = false;
                }
            }
            log(`${reqId} ROUTE: ${rawModel} -> ${model} family=${family} backend=${backend.url}`);

            const upstreamBodyStr = JSON.stringify(upstreamBody);

            // ── Step 5: Forward to upstream ──
            const backendUrl = new URL(backend.url);
            const transport = backend.useHttps ? https : http;
            const headers = {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${backend.apiKey}`
            };

            const respId  = generateId('resp');
            const itemId  = generateId('item');

            const proxyReq = transport.request({
                hostname: backendUrl.hostname,
                port:     backendUrl.port || (backend.useHttps ? 443 : 80),
                path:     backendUrl.pathname,
                method:   'POST',
                headers
            }, proxyRes => {
                buildSSEResponse(proxyRes, reqId, res, model, itemId, respId);
            });

            proxyReq.on('error', err => {
                log(`${reqId} ERROR: ${err.message}`);
                res.writeHead(502);
                res.end(JSON.stringify({ error: err.message }));
            });

            proxyReq.write(upstreamBodyStr);
            proxyReq.end();

        } catch (e) {
            log(`${reqId} PARSE ERR: ${e.message}`);
            res.writeHead(400);
            res.end(JSON.stringify({ error: e.message }));
        }
    });
});

server.listen(PORT, () => {
    log(`Codex proxy listening on :${PORT}`);
    log(`Providers:`);
    for (const p of PROVIDERS) {
        log(`  → ${p.url}`);
    }
    log('Models: Qwen | DeepSeek | Kimi | mimo-v2.5 (xiaomimimo)');
});
