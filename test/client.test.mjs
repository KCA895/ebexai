import test from 'node:test';
import assert from 'node:assert';
import { renderMarkdown, formatTranscript } from '../markdown.js';

test('a code block gets a copy button and keeps its content escaped', () => {
    const html = renderMarkdown('```\n<b>x</b>\n```');
    assert.match(html, /<button type="button" class="code-copy" aria-label="Salin kode"><\/button><pre><code>&lt;b&gt;x&lt;\/b&gt;<\/code><\/pre>/);
});

test('a downloaded chat names who said what', () => {
    const text = formatTranscript('Uji', [{ role: 'user', content: 'halo' }, { role: 'assistant', content: 'apa' }]);
    assert.strictEqual(text, 'Uji\n\nKamu:\nhalo\n\nEBEX:\napa\n');
});
import { createSSEParser } from '../sse.js';
import { isInsult } from '../toxic.js';
import { pickVoice } from '../voice.js';


test('reading aloud prefers a male Indonesian voice and otherwise lowers the pitch', () => {
    const voice = (name, lang = 'id-ID', localService = true) => ({ name, lang, localService });
    const male = voice('Microsoft Andika - Indonesian (Indonesia)');
    const female = voice('Damayanti');
    const online = voice('Google Bahasa Indonesia', 'id-ID', false);

    assert.deepStrictEqual(pickVoice([online, female, male]), { voice: male, pitch: 0.9 });
    // Online voices ignore the pitch setting, so an installed one is better
    assert.deepStrictEqual(pickVoice([online, female]), { voice: female, pitch: 0.6 });
    assert.deepStrictEqual(pickVoice([voice('Microsoft David', 'en-US'), online]), { voice: online, pitch: 0.6 });
    assert.deepStrictEqual(pickVoice([]), { voice: null, pitch: 0.6 });
});

test('only a message that is nothing but abuse gets scolded', () => {
    for (const text of ['anjing', 'Anjing lu!', 'lu tolol banget', 'dasar bangsat', 'gw tonjok lu', 'ebex tolol']) {
        assert.strictEqual(isInsult(text), true, text);
    }
    for (const text of ['anjing saya sakit, gimana ya', 'harga hajar aswad', 'kenapa anjing menggonggong?',
        'sialan, errornya muncul lagi', 'lu tau gak', 'halo', '']) {
        assert.strictEqual(isInsult(text), false, text);
    }
});

const event = (text) => `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`;

test('no words are lost when the network splits an event anywhere', () => {
    const stream = event('halo ') + event('dunia') + 'data: [DONE]\n\n';
    for (let cut = 1; cut < stream.length; cut++) {
        let out = '';
        const feed = createSSEParser((t) => { out += t; });
        feed(stream.slice(0, cut));
        feed(stream.slice(cut));
        assert.strictEqual(out, 'halo dunia', `cut at ${cut}`);
    }
});

test('numbered and bullet lists render, even right after a sentence', () => {
    assert.strictEqual(renderMarkdown('nih:\n1. satu\n2. dua'), '<p>nih:</p><ol start="1"><li>satu</li><li>dua</li></ol>');
    assert.strictEqual(renderMarkdown('- a\n* b'), '<ul><li>a</li><li>b</li></ul>');
});

test('code blocks and tables render', () => {
    assert.strictEqual(renderMarkdown('```js\nconst a = "<b>";\n```'), '<div class="code-block"><button type="button" class="code-copy" aria-label="Salin kode"></button><pre><code>const a = &quot;&lt;b&gt;&quot;;</code></pre></div>');
    assert.match(renderMarkdown('| a | b |\n|---|---|\n| 1 | 2 |'), /<th>a<\/th><th>b<\/th>.*<td>1<\/td><td>2<\/td>/);
});

test('model output cannot inject HTML or script links', () => {
    const html = renderMarkdown('<img src=x onerror=alert(1)> [x](javascript:alert(1)) [y](https://a.b/"onmouseover="z)');
    assert.ok(!/<img|href="javascript|"onmouseover/.test(html), html);
});

test('a multiplication sign is not turned into italics', () => {
    assert.strictEqual(renderMarkdown('2 * 3 * 4'), '<p>2 * 3 * 4</p>');
});
