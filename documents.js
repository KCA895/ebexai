// Turns a chosen file into text and picks what goes with each question. Nothing is uploaded here.
export const MAX_DOC_CHARS = 8000;       // sent with one question; the server cuts at the same length
export const MAX_STORED_CHARS = 200000;  // kept in the browser to pick from, about 60 pages
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_PDF_PAGES = 100;
const MAX_WORD_BYTES = 20 * 1024 * 1024; // unpacked; stops a tiny file from unpacking without end
const PIECE_CHARS = 900;
const GAP = '\n[...]\n';
// The "legacy" build also runs on older Safari. Loaded only when a PDF is chosen.
const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/legacy/build/';

const TEXT_NAME = /\.(txt|md|markdown|csv|tsv|json|log|xml|yaml|yml|html?|css|jsx?|tsx?|py|java|kt|c|h|cpp|cs|php|go|rs|rb|swift|sql|sh)$/i;

const fail = (code) => Object.assign(new Error(code), { code });

export const isPdf = (file) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
const isWord = (file) => /\.docx$/i.test(file.name);

async function pdfText(file) {
    const pdfjs = await import(`${PDFJS}pdf.min.mjs`);
    pdfjs.GlobalWorkerOptions.workerSrc = `${PDFJS}pdf.worker.min.mjs`;
    const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
    try {
        const pdf = await task.promise;
        let text = '';
        for (let n = 1; n <= Math.min(pdf.numPages, MAX_PDF_PAGES) && text.length <= MAX_STORED_CHARS; n++) {
            const page = await (await pdf.getPage(n)).getTextContent();
            text += page.items.map((item) => (item.str || '') + (item.hasEOL ? '\n' : '')).join('') + '\n\n';
        }
        return { text, more: pdf.numPages > MAX_PDF_PAGES };
    } finally {
        task.destroy();
    }
}

// A .docx is a zip; this finds one entry through the directory at its end.
function zipEntry(bytes, wanted) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let end = bytes.length - 22;
    while (end >= 0 && end > bytes.length - 22 - 65536 && view.getUint32(end, true) !== 0x06054b50) end--;
    if (end < 0 || view.getUint32(end, true) !== 0x06054b50) return null;
    let at = view.getUint32(end + 16, true);
    for (let i = view.getUint16(end + 10, true); i > 0; i--) {
        if (view.getUint32(at, true) !== 0x02014b50) return null;
        const nameLength = view.getUint16(at + 28, true);
        if (new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength)) === wanted) {
            const local = view.getUint32(at + 42, true);
            const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
            return { method: view.getUint16(at + 10, true), data: bytes.subarray(start, start + view.getUint32(at + 20, true)) };
        }
        at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    }
    return null;
}

async function unpack({ method, data }) {
    if (method === 0) return new TextDecoder().decode(data);
    const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) return new Blob(chunks).text();
        size += value.length;
        if (size > MAX_WORD_BYTES) throw fail('size');
        chunks.push(value);
    }
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decodeEntity = (whole, name) => {
    if (name[0] !== '#') return ENTITIES[name] ?? whole;
    const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
};

async function wordText(file) {
    let xml;
    try {
        const entry = zipEntry(new Uint8Array(await file.arrayBuffer()), 'word/document.xml');
        if (!entry) throw fail('type');
        xml = await unpack(entry);
    } catch (error) {
        throw error.code === 'size' ? error : fail('type');   // damaged, or not a Word file at all
    }
    const parts = xml.match(/<w:t(?:\s[^>]*)?>[^<]*<\/w:t>|<w:tab\/>|<w:br\/>|<\/w:p>/g) || [];
    const text = parts.map((part) => {
        if (part === '<w:tab/>') return '\t';
        if (part === '<w:br/>' || part === '</w:p>') return '\n';
        return part.slice(part.indexOf('>') + 1, -'</w:t>'.length).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, decodeEntity);
    }).join('');
    return { text, more: false };
}

export async function readDocument(file) {
    const pdf = isPdf(file);
    const word = isWord(file);
    if (!pdf && !word && !TEXT_NAME.test(file.name) && !file.type.startsWith('text/')) throw fail('type');
    if (file.size > MAX_FILE_BYTES) throw fail('size');

    const read = pdf ? await pdfText(file) : word ? await wordText(file) : { text: await file.text(), more: false };
    if (read.text.includes('\0')) throw fail('type');
    const text = read.text.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!text) throw fail('empty');   // a scanned PDF is pictures only

    return {
        name: file.name.replace(/[[\]\r\n]+/g, ' ').trim().slice(0, 60) || 'dokumen',
        text: text.slice(0, MAX_STORED_CHARS),
        truncated: read.more || text.length > MAX_STORED_CHARS
    };
}

// ===== Which parts of a long document go with a question =====

const OVERVIEW = /ringkas|rangkum|intisari|simpulkan|kesimpulan|garis besar|tentang apa|summar|overview/i;
const COMMON = new Set(('yang dan apa ini itu dari untuk dengan pada adalah atau saya aku gimana bagaimana kenapa siapa kapan '
    + 'berapa tolong jelaskan dokumen file dong gak ada isi soal lebih detail singkat kasih contoh lagi '
    + 'the and what is are how does this that for with from about please').split(' '));

// Pieces of roughly equal size, cut at line ends where possible.
function split(text) {
    const pieces = [];
    let piece = '';
    for (const line of text.split('\n')) {
        for (let at = 0; at === 0 || at < line.length; at += PIECE_CHARS) {
            const part = line.slice(at, at + PIECE_CHARS);
            if (piece && piece.length + part.length + 1 > PIECE_CHARS) {
                pieces.push(piece);
                piece = '';
            }
            piece += piece ? `\n${part}` : part;
        }
    }
    if (piece) pieces.push(piece);
    return pieces;
}

// First, last, middle, then the middles of what is left: any prefix covers the whole length.
function spread(count) {
    const order = new Set([0, count - 1]);
    for (let step = (count - 1) / 2; order.size < count; step /= 2) {
        for (let at = step; at < count - 1; at += step * 2) order.add(Math.round(at));
    }
    return [...order];
}

// The question before is searched too, so "jelaskan lebih detail" finds the same place.
// Only the current one decides whether a summary of the whole document is wanted.
export function pickParts(text, question, previous = '') {
    if (text.length <= MAX_DOC_CHARS) return text;
    const pieces = split(text);
    const lower = pieces.map((piece) => piece.toLowerCase());
    // Indonesian endings are dropped so "gudangnya" also finds "gudang".
    const asked = `${previous}\n${question}`.toLowerCase();
    const words = OVERVIEW.test(question) ? [] : [...new Set(asked.match(/[\p{L}\p{N}]{3,}/gu) || [])]
        .filter((word) => !COMMON.has(word))
        .map((word) => word.replace(/(?<=.{3})(nya|lah|kah)$/, ''));

    const scores = lower.map(() => 0);
    for (const word of words) {
        const counts = lower.map((piece) => piece.split(word).length - 1);
        const found = counts.filter(Boolean).length;
        if (!found) continue;
        const rarity = Math.log(1 + pieces.length / found);
        counts.forEach((count, i) => { scores[i] += rarity * Math.min(count, 3); });
    }
    const hits = scores.map((score, i) => i).filter((i) => scores[i] > 0).sort((a, b) => scores[b] - scores[a]);
    // The opening usually says what the document is, so it always goes along.
    const order = [0, ...hits, ...hits.flatMap((i) => [i + 1, i - 1]), ...spread(pieces.length)];

    const chosen = new Set();
    let size = 0;
    for (const i of order) {
        if (i < 0 || i >= pieces.length || chosen.has(i) || size + pieces[i].length + GAP.length > MAX_DOC_CHARS) continue;
        chosen.add(i);
        size += pieces[i].length + GAP.length;
    }
    const picked = [...chosen].sort((a, b) => a - b);
    return picked.map((i, n) => (n === 0 ? '' : i === picked[n - 1] + 1 ? '\n' : GAP) + pieces[i]).join('');
}
