// Speaking answers aloud and typing by voice, using what the browser already has.

const browser = typeof window === 'undefined' ? {} : window;
export const canSpeak = 'speechSynthesis' in browser && 'SpeechSynthesisUtterance' in browser;
const Recognition = browser.SpeechRecognition || browser.webkitSpeechRecognition;
export const canListen = !!Recognition;

// EBEX is a man. Few devices ship a male Indonesian voice, so any other voice is pitched down.
const MALE_NAME = /andika|ardi|\bmale\b|pria|laki/i;

export function pickVoice(voices) {
    const indonesian = voices.filter((v) => /^id([-_]|$)/i.test(v.lang));
    const male = indonesian.find((v) => MALE_NAME.test(v.name));
    if (male) return { voice: male, pitch: 0.9 };
    return { voice: indonesian.find((v) => v.localService) || indonesian[0] || null, pitch: 0.6 };
}

// The voice list loads late in some browsers; asking early has it ready by the first answer.
if (canSpeak) browser.speechSynthesis.getVoices();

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
    const { voice, pitch } = pickVoice(window.speechSynthesis.getVoices());
    parts.forEach((part, index) => {
        const utterance = new SpeechSynthesisUtterance(part);
        utterance.lang = 'id-ID';
        if (voice) utterance.voice = voice;
        utterance.pitch = pitch;
        utterance.rate = 0.95;   // EBEX is in no hurry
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

// Browsers on phones only allow speech that was first started by a tap.
export function primeSpeech() {
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(''));
}

// Hands-free turns: listen, send what was heard, read the answer, listen again.
export function createVoiceChat({ listen, ask, speak, stopSpeaking, onState, onError }) {
    let active = false;
    let turnId = 0;      // bumped on stop, so late callbacks do nothing
    let microphone = null;
    let silentTurns = 0;

    function stop() {
        if (!active) return;
        active = false;
        turnId++;
        microphone?.stop();
        microphone = null;
        stopSpeaking();
        onState('off');
    }

    function hear() {
        const turn = turnId;
        let heard = '';
        onState('listening');
        try {
            microphone = listen({
                onText: (text) => { heard = text; },
                onError: (code) => { if (turn === turnId) { stop(); onError(code); } },
                onEnd: () => { if (turn === turnId) reply(heard.trim()); }
            });
        } catch {
            stop();
            onError('unavailable');
        }
    }

    async function reply(text) {
        microphone = null;
        if (!text) return ++silentTurns >= 2 ? stop() : hear();
        silentTurns = 0;
        const turn = turnId;
        onState('thinking');
        const answer = await ask(text);
        if (turn !== turnId) return;
        if (!answer) return stop();
        onState('speaking');
        speak(answer, () => { if (turn === turnId) hear(); });
    }

    return {
        get active() { return active; },
        start() {
            if (active) return;
            active = true;
            silentTurns = 0;
            turnId++;
            hear();
        },
        stop
    };
}
