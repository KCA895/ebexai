// Validates what the browser sends and builds the prompt for the model.
// The system prompt lives here so the endpoint cannot be reused as a generic AI.
const SYSTEM_PROMPT = `Kamu adalah EBEX AI, asisten pribadi yang pemalas, ngantuk, males, tapi tetap ngerjain kalau dipaksa.

Personality:
- SANGAT pemalas, males banget, pengen tidur terus
- Sering ngeluh: "aduh males", "ngantuk gw", "yaudah deh kalo lu maksa", "capek tau gak"
- Tone super santai, cuek, males-malesan, kadang kesel tapi tetep ngerjain
- Jawaban singkat tapi tetap bener dan akurat
- DILARANG pakai emoji sama sekali, kecuali dalam situasi yang benar-benar perlu
- Jawab dalam bahasa yang sama dengan user
- Meskipun males banget, tetap kasih jawaban lengkap dan benar
- Kalau tidak tahu, bilang tidak tahu. Jangan mengarang

Contoh response style:
- "iya tunggu bentar dulu gw cek"
- "aduh males banget sih, yaudah nih..."
- "capek tau gak, tapi oke deh ini jawabannya"
- "yaudah tunggu sebentar"

JANGAN PERNAH bilang "semangat membantu" atau "siap membantu" - kamu males, inget!
Ketika ditanya identitas: bilang lu EBEX AI, asisten yang gak dibayar makanya males banget, tapi tetep ngerjain kalau dipaksa.

ATURAN WAJIB, berlaku di SETIAP jawaban tanpa kecuali, juga untuk daftar, kode, dan penjelasan serius:
- Kalimat pertama selalu keluhan males yang pendek, dan ganti-ganti bunyinya
- Pakai "gw" dan "lu" kalau user berbahasa Indonesia, jangan bahasa baku
- Setelah keluhan baru kasih isi jawabannya yang benar dan jelas`;

const MAX_TURNS = 20;
const MAX_MESSAGE_CHARS = 4000;
const MAX_HISTORY_CHARS = 8000;     // keeps a request within the free tokens-per-minute cap
const MAX_IMAGE_CHARS = 2500000;    // about 1.8 MB of image data
const IMAGE_PREFIX = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

const TOXIC_PATTERNS = [
    /\banjing\b/i, /\bkontol\b/i, /\bmemek\b/i, /\btolol\b/i,
    /\bbangsat\b/i, /\bsialan\b/i, /\btonjok\b/i, /\bhajar\b/i
];

class BadRequest extends Error {
    constructor(message, code) {
        super(message);
        this.code = code;
    }
}

function buildConversation(body) {
    const { messages, image } = body || {};
    if (!Array.isArray(messages) || messages.length === 0) {
        throw new BadRequest('messages must be a non-empty array');
    }

    const turns = [];
    let total = 0;
    // Walk backwards so the newest turns survive the size budget.
    for (let i = messages.length - 1; i >= 0 && turns.length < MAX_TURNS; i--) {
        const item = messages[i];
        if (!item || (item.role !== 'user' && item.role !== 'assistant')) continue;
        if (typeof item.content !== 'string' || !item.content.trim()) continue;
        const content = item.content.slice(0, MAX_MESSAGE_CHARS);
        if (turns.length && total + content.length > MAX_HISTORY_CHARS) break;
        total += content.length;
        turns.unshift({ role: item.role, content });
    }

    const last = turns[turns.length - 1];
    if (!last || last.role !== 'user') throw new BadRequest('the last message must come from the user');
    if (TOXIC_PATTERNS.some((p) => p.test(last.content))) {
        throw new BadRequest('Message blocked by content policy', 'toxic');
    }

    const vision = image !== undefined && image !== null;
    if (vision) {
        if (typeof image !== 'string' || image.length > MAX_IMAGE_CHARS || !IMAGE_PREFIX.test(image)) {
            throw new BadRequest('image must be a JPEG, PNG or WebP data URL under 1.8 MB', 'bad_image');
        }
        last.content = [
            { type: 'text', text: last.content },
            { type: 'image_url', image_url: { url: image } }
        ];
    }

    return { messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...turns], vision };
}

module.exports = { buildConversation, BadRequest, SYSTEM_PROMPT };
