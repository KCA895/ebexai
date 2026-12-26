// AI providers with automatic fallback. All are OpenAI-compatible.
const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

const HEADER_TIMEOUT_MS = 20000;

// Ordered list of targets to try. Each model has its own free quota on Groq.
function buildTargets(env, { vision = false } = {}) {
    const targets = [];
    const groqKey = env.GROQ_API_KEY;
    if (groqKey) {
        if (vision) {
            targets.push({ name: 'groq', url: GROQ_URL, key: groqKey,
                model: env.GROQ_VISION_MODEL || 'qwen/qwen3.8-27b',
                extra: { reasoning_effort: 'none' } });
        } else {
            const models = (env.GROQ_MODELS || 'openai/gpt-oss-120b,openai/gpt-oss-20b')
                .split(',').map((m) => m.trim()).filter(Boolean);
            for (const model of models) {
                targets.push({ name: 'groq', url: GROQ_URL, key: groqKey, model,
                    extra: model.startsWith('openai/gpt-oss')
                        ? { reasoning_effort: 'low', include_reasoning: false } : {} });
            }
        }
    }
    // Optional last resort (text only): set OPENROUTER_API_KEY and OPENROUTER_MODEL.
    if (!vision && env.OPENROUTER_API_KEY && env.OPENROUTER_MODEL) {
        targets.push({ name: 'openrouter', url: OPENROUTER_URL, key: env.OPENROUTER_API_KEY,
            model: env.OPENROUTER_MODEL, extra: {} });
    }
    return targets;
}

// Returns { ok: true, response, target } or { ok: false, status, retryAfter }.
async function openStream({ targets, messages, signal, fetchImpl = fetch, log = console }) {
    let rateLimited = false;
    let retryAfter = 0;

    for (const target of targets) {
        if (signal && signal.aborted) break;

        const controller = new AbortController();
        const onAbort = () => controller.abort();
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        const timer = setTimeout(onAbort, HEADER_TIMEOUT_MS);

        try {
            const response = await fetchImpl(target.url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${target.key}`
                },
                body: JSON.stringify({
                    model: target.model,
                    messages,
                    temperature: 0.7,
                    max_completion_tokens: 1024,
                    stream: true,
                    ...target.extra
                }),
                signal: controller.signal
            });

            if (response.ok) return { ok: true, response, target };

            const detail = await response.text().catch(() => '');
            log.error(`AI ${target.name}/${target.model} failed: ${response.status} ${detail.slice(0, 300)}`);
            if (response.status === 429) {
                rateLimited = true;
                const wait = Number(response.headers.get('retry-after')) || 0;
                if (wait && (!retryAfter || wait < retryAfter)) retryAfter = wait;
            }
        } catch (error) {
            log.error(`AI ${target.name}/${target.model} unreachable: ${error.message}`);
        } finally {
            // The timeout only guards the wait for headers, not the streamed body.
            clearTimeout(timer);
        }
    }

    return { ok: false, status: rateLimited ? 429 : 502, retryAfter };
}

module.exports = { buildTargets, openStream };
