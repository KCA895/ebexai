// Reads a server-sent-events stream. Network chunks can split a line anywhere,
// so incomplete lines are kept until the rest arrives.
export function createSSEParser(onText) {
    let buffer = '';
    return function feed(chunk) {
        buffer += chunk;
        let end;
        while ((end = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, end).trim();
            buffer = buffer.slice(end + 1);
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (!data || data === '[DONE]') continue;
            try {
                const text = JSON.parse(data).choices?.[0]?.delta?.content;
                if (text) onText(text);
            } catch (error) {
                // Not a JSON event; ignore it.
            }
        }
    };
}
