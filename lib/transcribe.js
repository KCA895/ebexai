// Turns a short voice recording into text, for browsers without their own recogniser.
const URL = 'https://api.groq.com/openai/v1/audio/transcriptions';

// The provider reads the format from the file name.
const EXTENSIONS = {
    'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a',
    'audio/aac': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav'
};

const extensionFor = (contentType) => EXTENSIONS[String(contentType || '').split(';')[0].trim().toLowerCase()];

// Returns { ok: true, text } or { ok: false, status, retryAfter }.
async function transcribe({ env, audio, contentType, signal, fetchImpl = fetch, log = console }) {
    const form = new FormData();
    form.append('file', new Blob([audio], { type: contentType }), `suara.${extensionFor(contentType)}`);
    form.append('model', env.GROQ_TRANSCRIBE_MODEL || 'whisper-large-v3-turbo');
    form.append('language', 'id');

    try {
        const response = await fetchImpl(URL, {
            method: 'POST',
            headers: { Authorization: `Bearer ${env.GROQ_API_KEY}` },
            body: form,
            signal: AbortSignal.any([AbortSignal.timeout(30000), ...(signal ? [signal] : [])])
        });
        if (response.ok) return { ok: true, text: String((await response.json()).text || '').trim() };
        const detail = await response.text().catch(() => '');
        log.error(`Transcription failed: ${response.status} ${detail.slice(0, 300)}`);
        return { ok: false, status: response.status, retryAfter: Number(response.headers.get('retry-after')) || 0 };
    } catch (error) {
        log.error(`Transcription unreachable: ${error.message}`);
        return { ok: false, status: 502, retryAfter: 0 };
    }
}

module.exports = { transcribe, extensionFor };
