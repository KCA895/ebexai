// Turns a chosen file into the text sent with a question. Nothing is uploaded here.
export const MAX_DOC_CHARS = 8000;   // the server cuts at the same length
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_PDF_PAGES = 30;
// The "legacy" build also runs on older Safari. Loaded only when a PDF is chosen.
const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/legacy/build/';

const TEXT_NAME = /\.(txt|md|markdown|csv|tsv|json|log|xml|yaml|yml|html?|css|jsx?|tsx?|py|java|kt|c|h|cpp|cs|php|go|rs|rb|swift|sql|sh)$/i;

const fail = (code) => Object.assign(new Error(code), { code });

export const isPdf = (file) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);

async function pdfText(file) {
    const pdfjs = await import(`${PDFJS}pdf.min.mjs`);
    pdfjs.GlobalWorkerOptions.workerSrc = `${PDFJS}pdf.worker.min.mjs`;
    const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
    try {
        const pdf = await task.promise;
        let text = '';
        for (let n = 1; n <= Math.min(pdf.numPages, MAX_PDF_PAGES) && text.length <= MAX_DOC_CHARS; n++) {
            const page = await (await pdf.getPage(n)).getTextContent();
            text += page.items.map((item) => (item.str || '') + (item.hasEOL ? '\n' : '')).join('') + '\n\n';
        }
        return { text, more: pdf.numPages > MAX_PDF_PAGES };
    } finally {
        task.destroy();
    }
}

export async function readDocument(file) {
    const pdf = isPdf(file);
    if (!pdf && !TEXT_NAME.test(file.name) && !file.type.startsWith('text/')) throw fail('type');
    if (file.size > MAX_FILE_BYTES) throw fail('size');

    const read = pdf ? await pdfText(file) : { text: await file.text(), more: false };
    if (read.text.includes('\0')) throw fail('type');
    const text = read.text.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!text) throw fail('empty');   // a scanned PDF is pictures only

    return {
        name: file.name.replace(/[[\]\r\n]+/g, ' ').trim().slice(0, 60) || 'dokumen',
        text: text.slice(0, MAX_DOC_CHARS),
        truncated: read.more || text.length > MAX_DOC_CHARS
    };
}
