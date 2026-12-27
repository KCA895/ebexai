// Small, safe Markdown renderer. All input is HTML-escaped before any tag is added.
export function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (c) =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function inline(text) {
    // Split out code spans first so their contents are never formatted.
    return text.split(/(`[^`\n]+`)/).map((part) => {
        if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) {
            return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
        }
        return escapeHtml(part)
            .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
                '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
            .replace(/\*\*(\S(?:.*?\S)?)\*\*/g, '<strong>$1</strong>')
            .replace(/(^|[^*\w])\*(\S(?:[^*]*?\S)?)\*(?![*\w])/g, '$1<em>$2</em>');
    }).join('');
}

const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBER = /^\s*(\d+)[.)]\s+(.*)$/;
const HEADING = /^\s*#{1,6}\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const FENCE = /^\s*```/;
const DIVIDER = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

const cells = (row) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
const isTableStart = (lines, i) =>
    lines[i].includes('|') && i + 1 < lines.length && lines[i + 1].includes('|') && DIVIDER.test(lines[i + 1]);
const startsBlock = (lines, i) =>
    [BULLET, NUMBER, HEADING, QUOTE, FENCE].some((re) => re.test(lines[i])) || isTableStart(lines, i);

// Plain text version of a chat, for downloading.
export function formatTranscript(title, messages) {
    const lines = messages.map((m) => `${m.role === 'user' ? 'Kamu' : 'EBEX'}:\n${m.content}\n`);
    return `${title}\n\n${lines.join('\n')}`;
}

export function renderMarkdown(source) {
    const lines = String(source).replace(/\r\n?/g, '\n').split('\n');
    const html = [];
    let i = 0;

    const collect = (pattern, group) => {
        const found = [];
        while (i < lines.length && pattern.test(lines[i])) found.push(lines[i++].match(pattern)[group]);
        return found;
    };

    while (i < lines.length) {
        const line = lines[i];
        if (!line.trim()) { i++; continue; }

        if (FENCE.test(line)) {
            const code = [];
            i++;
            while (i < lines.length && !FENCE.test(lines[i])) code.push(lines[i++]);
            i++;
            html.push(`<div class="code-block"><button type="button" class="code-copy" aria-label="Salin kode"></button><pre><code>${escapeHtml(code.join('\n'))}</code></pre></div>`);
        } else if (HEADING.test(line)) {
            html.push(`<h4>${inline(line.match(HEADING)[1])}</h4>`);
            i++;
        } else if (isTableStart(lines, i)) {
            const head = cells(lines[i]);
            i += 2;
            const rows = [];
            while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
            const tr = (row, tag) => `<tr>${row.map((c) => `<${tag}>${inline(c)}</${tag}>`).join('')}</tr>`;
            html.push(`<div class="table-wrap"><table><thead>${tr(head, 'th')}</thead><tbody>${
                rows.map((r) => tr(r, 'td')).join('')}</tbody></table></div>`);
        } else if (BULLET.test(line)) {
            html.push(`<ul>${collect(BULLET, 1).map((t) => `<li>${inline(t)}</li>`).join('')}</ul>`);
        } else if (NUMBER.test(line)) {
            const start = Number(line.match(NUMBER)[1]);
            html.push(`<ol start="${start}">${collect(NUMBER, 2).map((t) => `<li>${inline(t)}</li>`).join('')}</ol>`);
        } else if (QUOTE.test(line)) {
            html.push(`<blockquote>${collect(QUOTE, 1).map(inline).join('<br>')}</blockquote>`);
        } else {
            const text = [];
            while (i < lines.length && lines[i].trim() && (!text.length || !startsBlock(lines, i))) text.push(lines[i++]);
            html.push(`<p>${text.map(inline).join('<br>')}</p>`);
        }
    }
    return html.join('');
}
