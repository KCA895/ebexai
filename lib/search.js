// Web search uses the browser tool built into Groq's gpt-oss models (free, but scarce).
// Their stream also carries whole web pages, so only the answer and the addresses of
// the pages are passed on.
const searchTargets = (targets) => targets
    .filter((target) => target.name === 'groq' && target.model.startsWith('openai/gpt-oss'))
    .map((target) => ({ ...target, extra: { ...target.extra, tools: [{ type: 'browser_search' }], tool_choice: 'required' } }));

const CITATION = /【[^】]*】/g;
const MAX_SOURCES = 3;

const event = (content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;

// A title goes inside a Markdown link, so nothing in it may break out of one.
const cleanTitle = (title) => String(title || '').replace(/[[\]【】*`\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90);
const cleanUrl = (url) => url.replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\s/g, '%20');

function createAnswerFilter() {
    const decoder = new TextDecoder();
    const titles = new Map();   // address -> title, from the result list
    const opened = new Set();   // pages the model actually read
    let buffer = '';
    let held = '';              // the start of a citation mark still being written
    let answered = false;

    function readTools(tools) {
        for (const tool of tools) {
            for (const result of tool.search_results?.results || []) {
                if (!/^https?:\/\//.test(result.url || '')) continue;
                if (tool.name === 'browser.search') titles.set(result.url, result.title);
                else opened.add(result.url);
            }
        }
    }

    function text(content) {
        let ready = (held + content).replace(CITATION, '');
        const open = ready.indexOf('【');
        held = open === -1 ? '' : ready.slice(open);
        if (open !== -1) ready = ready.slice(0, open);
        if (!ready) return '';
        answered = true;
        return event(ready);
    }

    function line(raw) {
        if (!raw.startsWith('data: {')) return '';
        let delta;
        try { delta = JSON.parse(raw.slice(6)).choices?.[0]?.delta; } catch (e) { return ''; }
        if (delta?.executed_tools) readTools(delta.executed_tools);
        return delta?.content ? text(delta.content) : '';
    }

    function sources() {
        const urls = [...(opened.size ? opened : titles.keys())].slice(0, MAX_SOURCES);
        if (!answered || !urls.length) return '';
        const list = urls.map((url) => `- [${cleanTitle(titles.get(url)) || new URL(url).hostname}](${cleanUrl(url)})`);
        return event(`\n\nSumber:\n${list.join('\n')}`);
    }

    return {
        feed(chunk) {
            buffer += decoder.decode(chunk, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop();
            return lines.map(line).join('');
        },
        end: () => `${line(buffer + decoder.decode())}${sources()}data: [DONE]\n\n`
    };
}

module.exports = { searchTargets, createAnswerFilter };
