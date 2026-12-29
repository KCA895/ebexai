// Speaking answers aloud and typing by voice, using what the browser already has.

const browser = typeof window === 'undefined' ? {} : window;
export const canSpeak = 'speechSynthesis' in browser && 'SpeechSynthesisUtterance' in browser;
const Recognition = browser.SpeechRecognition || browser.webkitSpeechRecognition;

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
    // The list of web pages under an answer is for reading, not for listening.
    text = text.replace(/\n\s*Sumber:\s*\n[\s\S]*$/, '');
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

// ---------- Listening ----------
// The browser's own recogniser is used when it has one. Otherwise (Firefox and others)
// the voice is recorded and the server turns it into text.

const Recorder = browser.MediaRecorder;
const AudioContextClass = browser.AudioContext || browser.webkitAudioContext;
const canRecord = !!(browser.navigator?.mediaDevices?.getUserMedia && Recorder && AudioContextClass);
export const canListen = !!Recognition || canRecord;

let transcriber = null;    // (audioBlob) => Promise<text>, given by the app
export function setTranscriber(fn) { transcriber = fn; }

let audioContext = null;   // made during a tap, then reused
function wakeAudio() {
    if (!AudioContextClass) return null;
    audioContext ||= new AudioContextClass();
    if (audioContext.state === 'suspended') audioContext.resume();
    return audioContext;
}

// Called with the loudness (0..1) every moment. Says when the recording is over:
// 'stop' after a pause (or at the length limit), 'empty' when nobody spoke.
export function createSilenceDetector({ quietMs = 1300, noSpeechMs = 7000, maxMs = 30000 } = {}) {
    let floor = 0.01;      // the room's own noise
    let spoken = 0;        // time speech was last heard
    let loud = 0;          // moments of speech so far
    return (level, elapsed) => {
        floor = level < floor ? level : floor + (level - floor) * 0.01;
        if (level > Math.max(0.02, floor * 2.5)) { spoken = elapsed; loud++; }
        if (loud >= 3 && elapsed - spoken >= quietMs) return 'stop';
        if (loud < 3 && elapsed >= noSpeechMs) return 'empty';
        if (elapsed >= maxMs) return 'stop';
        return null;
    };
}

function listenRecorded({ onText, onEnd, onError }) {
    const context = wakeAudio();
    let recorder = null;
    let stream = null;
    let timer = 0;
    let cancelled = false;
    let ended = false;

    const release = () => {
        clearInterval(timer);
        stream?.getTracks().forEach((track) => track.stop());
    };
    const end = () => {
        if (ended) return;
        ended = true;
        release();
        onEnd();
    };

    navigator.mediaDevices.getUserMedia({ audio: true }).then((media) => {
        stream = media;
        // Cancelled while the permission question was still open: let the microphone go
        if (cancelled) {
            release();
            return end();
        }
        const chunks = [];
        const source = context.createMediaStreamSource(stream);
        const analyser = context.createAnalyser();
        analyser.fftSize = 1024;
        source.connect(analyser);
        const samples = new Uint8Array(analyser.fftSize);
        const detect = createSilenceDetector();
        const started = Date.now();
        let heardNothing = false;

        recorder = new Recorder(stream);
        recorder.ondataavailable = (event) => chunks.push(event.data);
        recorder.onstop = async () => {
            release();
            source.disconnect();
            if (cancelled || heardNothing) return end();
            try {
                const text = await transcriber(new Blob(chunks, { type: recorder.mimeType || chunks[0]?.type }));
                if (!cancelled && text) onText(text);
            } catch (error) {
                if (!cancelled) onError(error.code || 'failed');
            }
            end();
        };
        recorder.start();
        timer = setInterval(() => {
            analyser.getByteTimeDomainData(samples);
            const level = Math.sqrt(samples.reduce((sum, v) => sum + ((v - 128) / 128) ** 2, 0) / samples.length);
            const verdict = detect(level, Date.now() - started);
            if (!verdict) return;
            heardNothing = verdict === 'empty';
            clearInterval(timer);
            recorder.stop();
        }, 100);
    }).catch((error) => {
        if (!cancelled) onError(error.name === 'NotAllowedError' ? 'not-allowed' : 'unavailable');
        end();
    });

    return {
        // stop: forget it. finish: the person is done talking, use what was recorded.
        stop() {
            cancelled = true;
            if (recorder?.state === 'recording') recorder.stop();
            queueMicrotask(end);
        },
        finish() {
            if (!recorder) this.stop();   // nothing recorded yet
            else if (recorder.state === 'recording') recorder.stop();
        }
    };
}

// These mean the built-in recogniser exists but cannot work in this browser.
const BROKEN = ['network', 'service-not-allowed', 'language-not-supported'];
let recogniserBroken = false;

// Returns { stop, finish }. onText gets everything heard so far.
export function listen(handlers) {
    wakeAudio();   // still inside the tap, in case the recorder has to take over
    if (!Recognition || (recogniserBroken && canRecord)) return listenRecorded(handlers);

    const recognition = new Recognition();
    let replacement = null;
    recognition.lang = 'id-ID';
    recognition.interimResults = true;
    recognition.onresult = (event) => handlers.onText([...event.results].map((r) => r[0].transcript).join(''));
    recognition.onerror = (event) => {
        if (event.error === 'aborted' || event.error === 'no-speech') return;
        if (BROKEN.includes(event.error) && canRecord && transcriber) {
            recogniserBroken = true;
            replacement = listenRecorded(handlers);
        } else {
            handlers.onError(event.error);
        }
    };
    recognition.onend = () => { if (!replacement) handlers.onEnd(); };
    recognition.start();
    return {
        stop: () => (replacement ? replacement.stop() : recognition.abort()),
        finish: () => (replacement ? replacement.finish() : recognition.stop())
    };
}

// Browsers on phones only allow speech that was first started by a tap.
export function primeSpeech() {
    wakeAudio();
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
