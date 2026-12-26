// Speaking answers aloud and typing by voice, using what the browser already has.

export const canSpeak = 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
export const canListen = !!Recognition;

let speaking = null;   // { onEnd } of the answer being read

export function stopSpeaking() {
    if (!speaking) return;
    const { onEnd } = speaking;
    speaking = null;
    window.speechSynthesis.cancel();
    onEnd();
}

// Chrome cuts long utterances off, so the text is read sentence by sentence.
export function speak(text, onEnd) {
    stopSpeaking();
    const parts = text.match(/[^.!?\n]{1,200}[.!?]?/g)?.map((part) => part.trim()).filter(Boolean) || [];
    if (!parts.length) return onEnd();
    const current = { onEnd };
    speaking = current;
    parts.forEach((part, index) => {
        const utterance = new SpeechSynthesisUtterance(part);
        utterance.lang = 'id-ID';
        const done = () => {
            if (speaking === current && index === parts.length - 1) {
                speaking = null;
                onEnd();
            }
        };
        utterance.onend = done;
        utterance.onerror = done;
        window.speechSynthesis.speak(utterance);
    });
}

// Returns { stop }. onText gets everything heard so far.
export function listen({ onText, onEnd, onError }) {
    const recognition = new Recognition();
    recognition.lang = 'id-ID';
    recognition.interimResults = true;
    recognition.onresult = (event) => onText([...event.results].map((r) => r[0].transcript).join(''));
    recognition.onerror = (event) => {
        if (event.error !== 'aborted' && event.error !== 'no-speech') onError(event.error);
    };
    recognition.onend = onEnd;
    recognition.start();
    return { stop: () => recognition.abort() };
}
