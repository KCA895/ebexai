// Firebase Configuration (public by design; access is controlled by firestore.rules)
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js';
import { getAuth, signInWithEmailAndPassword, createUserWithEmailAndPassword, signInWithPopup, signInWithRedirect, GoogleAuthProvider, signInAnonymously, onAuthStateChanged, signOut } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js';
import { getFirestore, collection, addDoc, query, where, getDocs, updateDoc, deleteDoc, doc, serverTimestamp, orderBy } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js';
import { getAnalytics } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-analytics.js';
import { initializeAppCheck, ReCaptchaV3Provider } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-app-check.js';

import { initChatManager, createNewChat as createChat, loadAllChats, switchChat, getCurrentChatId, setCurrentChatId, updateChatLastMessage, renameCurrentChat } from './chat-manager.js?v=20261226';
import { renderMarkdown, escapeHtml } from './markdown.js';
import { createSSEParser } from './sse.js';
import { collectUserData } from './tracking.js';

const firebaseConfig = {
    apiKey: "AIzaSyBAWba58DN7kAWdI0vcHVIVuiOxXX6ZbBY",
    authDomain: "ebex-7fc7b.firebaseapp.com",
    projectId: "ebex-7fc7b",
    storageBucket: "ebex-7fc7b.firebasestorage.app",
    messagingSenderId: "831855823070",
    appId: "1:831855823070:web:0578de78870123226a9a4f",
    measurementId: "G-Q93SLJQ0W5"
};

// All AI requests go through the server, so the AI key never reaches the browser.
// config.js says where that server is ('' means the same address as this page).
const isLocal = ['localhost', '127.0.0.1', ''].includes(location.hostname);
let apiBase = window.EBEX_API_BASE ?? 'https://ebexai.onrender.com';
if (apiBase && isLocal && location.port !== '3001') apiBase = 'http://localhost:3001';
const CHAT_URL = `${apiBase}/api/chat`;

const app = initializeApp(firebaseConfig);

// Firebase App Check (anti-abuse). To enable: create a reCAPTCHA v3 key in the
// Firebase Console -> App Check and paste the SITE key below.
const APP_CHECK_SITE_KEY = '';
if (APP_CHECK_SITE_KEY) {
    try {
        initializeAppCheck(app, {
            provider: new ReCaptchaV3Provider(APP_CHECK_SITE_KEY),
            isTokenAutoRefreshEnabled: true
        });
    } catch (e) {
        console.warn('App Check failed to start', e);
    }
}

const auth = getAuth(app);
const db = getFirestore(app);

const CONSENT_KEY = 'ebex_consent_v1';
const BOT_AVATAR = '<div class="message-icon bot-avatar"><img src="IMG_20241005_231150.jpg" alt="EBEX AI" /></div>';

let currentUser = null;
let sessionId = null;
let userDataCollected = false;
let analyticsStarted = false;
let activeRequest = null;   // AbortController of the reply being written
let pendingImage = null;    // image waiting to be sent
let lastImage = null;       // kept so "Ulangi" can resend it
let loadToken = 0;

const $ = (id) => document.getElementById(id);
const storage = {
    get(key) { try { return localStorage.getItem(key); } catch (e) { return null; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch (e) { /* private mode */ } }
};

// ========== AUTHENTICATION ==========

function readCredentials() {
    const email = $('email').value.trim().toLowerCase();
    const password = $('password').value;
    if (!email || !password) {
        alert('Isi email dan password dulu.');
        return null;
    }
    return { email, password };
}

const AUTH_ERRORS = {
    'auth/invalid-credential': 'Email atau password salah.',
    'auth/wrong-password': 'Email atau password salah.',
    'auth/user-not-found': 'Belum ada akun dengan email ini.',
    'auth/invalid-email': 'Format email salah.',
    'auth/email-already-in-use': 'Email ini sudah terdaftar. Silakan masuk.',
    'auth/weak-password': 'Password terlalu lemah. Minimal 6 karakter.',
    'auth/too-many-requests': 'Terlalu banyak percobaan. Tunggu sebentar.',
    'auth/unauthorized-domain': 'Domain ini belum diizinkan di Firebase (Authentication → Settings → Authorized domains).'
};
const authError = (error) => alert(AUTH_ERRORS[error.code] || `Gagal masuk: ${error.code || error.message}`);

window.emailLogin = async () => {
    const c = readCredentials();
    if (!c) return;
    try { await signInWithEmailAndPassword(auth, c.email, c.password); } catch (error) { authError(error); }
};

window.emailSignup = async () => {
    const c = readCredentials();
    if (!c) return;
    if (c.password.length < 6) return alert('Password minimal 6 karakter.');
    try { await createUserWithEmailAndPassword(auth, c.email, c.password); } catch (error) { authError(error); }
};

// Popup on desktop, redirect on mobile (popups get blocked there)
window.googleLogin = async () => {
    const provider = new GoogleAuthProvider();
    const isMobile = /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || window.innerWidth <= 768;
    try {
        if (isMobile) await signInWithRedirect(auth, provider);
        else await signInWithPopup(auth, provider);
    } catch (error) {
        if (['auth/popup-blocked', 'auth/cancelled-popup-request', 'auth/popup-closed-by-user'].includes(error.code)) {
            try { await signInWithRedirect(auth, provider); return; } catch (e) { /* fall through */ }
        }
        authError(error);
    }
};

window.anonymousLogin = async () => {
    try { await signInAnonymously(auth); } catch (error) { authError(error); }
};

window.logout = async () => {
    try {
        activeRequest?.abort();
        await signOut(auth);
    } catch (error) {
        alert('Gagal keluar: ' + error.message);
    }
};

onAuthStateChanged(auth, async (user) => {
    currentUser = user;
    userDataCollected = false;
    pendingImage = lastImage = null;
    showImagePreview();

    $('auth-container').style.display = user ? 'none' : 'flex';
    $('chat-container').style.display = user ? 'flex' : 'none';
    if (!user) {
        sessionId = null;
        $('chat-messages').innerHTML = '';
        $('consent-modal').hidden = true;
        return;
    }

    sessionId = Date.now().toString();
    // On small screens start with the sidebar closed so it does not cover the chat
    if (window.innerWidth <= 1024) $('chat-sidebar').classList.add('collapsed');

    if (storage.get(CONSENT_KEY) === null) window.openConsent();
    else applyConsent();

    initChatManager(db, user.uid);
    await loadAllChats();
    const chatId = getCurrentChatId();
    if (chatId) {
        await switchChat(chatId);   // also restores the chat title
    } else {
        const created = await createChat();
        if (created) setCurrentChatId(created);
    }
});

// ========== PRIVACY CONSENT ==========

function applyConsent() {
    if (!currentUser || storage.get(CONSENT_KEY) !== 'yes') return;
    if (!analyticsStarted) {
        analyticsStarted = true;
        try { getAnalytics(app); } catch (e) { /* blocked by the browser */ }
    }
    if (!userDataCollected) {
        userDataCollected = true;
        collectUserData(db, currentUser, sessionId).catch((error) => {
            userDataCollected = false;
            console.warn('Could not save device data', error);
        });
    }
}

window.openConsent = () => { $('consent-modal').hidden = false; };

window.answerConsent = (agreed) => {
    storage.set(CONSENT_KEY, agreed ? 'yes' : 'no');
    $('consent-modal').hidden = true;
    applyConsent();
};

// ========== SENDING MESSAGES ==========

const TOXIC_PATTERNS = [
    /\btonjok\b/i, /\bhajar\b/i, /\bpukul\b/i, /\btampol\b/i,
    /\bgebuk\b/i, /\bjidat\b/i, /\bmuka\s+lu\b/i, /\bmuka\s+loe\b/i,
    /\banjing\b/i, /\bkontol\b/i, /\bmemek\b/i, /\btolol\b/i,
    /\bbangsat\b/i, /\bsetan\b/i, /\bsialan\b/i
];

const ROASTS = [
    'woi males banget gw diancem. lu kira gw takut? gw AI bro, lu mau tonjok layar?',
    'coba deh tonjok, gw tunggu. oh wait, gw di internet, gak bisa kena. yaudah ngantuk gw.',
    'dasar user toxic. gw males layan yang kayak gini. tapi karena gw baik, gw tetep jawab: lu salah alamat bro.',
    'aduh kasar banget sih lu. gw cuma AI males-malesan, bukan tukang berantem. yaudah lanjut apa enggak?',
    'oke oke gw ngerti lu lagi emosi. tapi males gw kalo diancam. mending tanya yang bener deh.',
    'tonjok gw? lu sadar gw gak punya badan kan? males banget dah gw layan yang kayak gini.'
];

window.sendMessage = async () => {
    // While a reply is being written, the send button works as a stop button.
    if (activeRequest) return activeRequest.abort();

    const input = $('chat-input');
    const image = pendingImage;
    const message = input.value.trim() || (image ? 'ini gambar apa?' : '');
    if (!message || !currentUser) return;

    let chatId = getCurrentChatId();
    if (!chatId) {
        chatId = await createChat();
        if (!chatId) return alert('Gagal membuat chat. Cek koneksi internet.');
    }

    input.value = '';
    resizeInput();
    pendingImage = null;
    showImagePreview();
    lastImage = image ? { chatId, data: image } : null;

    addMessageToUI('user', message, { image });
    // Saved in the background so the AI request is not delayed.
    const saved = saveChatMessage(chatId, 'user', image ? `[gambar] ${message}` : message);

    if (TOXIC_PATTERNS.some((pattern) => pattern.test(message))) {
        const roast = ROASTS[Math.floor(Math.random() * ROASTS.length)];
        const node = addMessageToUI('bot', roast);
        await saved;
        node.dataset.docId = (await saveChatMessage(chatId, 'bot', roast)) || '';
        return;
    }

    await streamReply(chatId, image, saved);
    if (!('ontouchstart' in window)) input.focus();
};

window.handleKeyPress = (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        if (!activeRequest) window.sendMessage();
    }
};

function setBusy(busy) {
    const button = $('btn-send');
    button.classList.toggle('is-busy', busy);
    button.title = button.ariaLabel = busy ? 'Berhenti' : 'Kirim';
}

// The conversation as currently shown, without error notices.
function collectHistory() {
    return [...$('chat-messages').querySelectorAll('.message:not([data-error]):not(.typing-indicator-msg)')]
        .map((node) => ({
            role: node.classList.contains('user-message') ? 'user' : 'assistant',
            content: node.dataset.raw || ''
        }))
        .filter((m) => m.content)
        .slice(-20);
}

function errorText(status, info) {
    if (info?.code === 'quota') return 'aduh, jatah AI gratis lagi abis. coba lagi ntar deh.';
    if (info?.code === 'daily_limit') return 'jatah lu hari ini udah abis. besok lagi ya, gw mau tidur.';
    if (status === 429) return `pelan-pelan napa. tunggu ${info?.retryAfter || 60} detik.`;
    if (status === 401) return 'sesi lu abis. logout terus masuk lagi deh.';
    if (info?.code === 'bad_image') return 'gambarnya kegedean atau gak kebaca. ganti yang lain deh.';
    if (info?.code === 'toxic') return 'males ah, bahasanya kasar.';
    return 'males banget, error nih. coba lagi deh.';
}

// Returns true when a reply (complete or stopped half-way) was received.
async function streamReply(chatId, image, previousSave) {
    const controller = new AbortController();
    activeRequest = controller;
    setBusy(true);
    const history = collectHistory();
    const typing = addTypingIndicator();
    const container = $('chat-messages');
    let node = null;
    let fullText = '';
    let frame = 0;

    const paint = () => {
        frame = 0;
        const nearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 120;
        node.querySelector('.message-content').innerHTML = renderMarkdown(fullText);
        if (nearBottom) container.scrollTop = container.scrollHeight;
    };
    const onText = (text) => {
        fullText += text;
        if (!node) {
            typing.remove();
            node = addMessageToUI('bot', '');
            node.classList.add('streaming-message');
        }
        if (!frame) frame = requestAnimationFrame(paint);
    };

    try {
        const token = await currentUser.getIdToken();
        const response = await fetch(CHAT_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ messages: history, ...(image && { image }) }),
            signal: controller.signal
        });
        if (!response.ok) {
            const info = await response.json().catch(() => null);
            throw Object.assign(new Error('HTTP ' + response.status), { notice: errorText(response.status, info) });
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        const feed = createSSEParser(onText);
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            feed(decoder.decode(value, { stream: true }));
        }
        feed(decoder.decode() + '\n');
        if (!fullText) throw new Error('empty reply');
    } catch (error) {
        const stopped = error.name === 'AbortError' || controller.signal.aborted;
        if (!fullText && container.contains(typing)) {
            const notice = stopped ? 'yaudah, gak jadi.' : (error.notice || errorText());
            addMessageToUI('bot', notice, { error: true });
        }
        if (!stopped) console.warn('Reply failed:', error.message);
    } finally {
        typing.remove();
        if (node) {
            cancelAnimationFrame(frame);
            node.dataset.raw = fullText;
            paint();
            node.classList.remove('streaming-message');
        }
        if (activeRequest === controller) {
            activeRequest = null;
            setBusy(false);
        }
    }

    if (!fullText) return false;
    await previousSave;
    const id = await saveChatMessage(chatId, 'bot', fullText);
    if (node) node.dataset.docId = id || '';
    return true;
}

window.regenerateReply = async (button) => {
    if (activeRequest) return;
    const chatId = getCurrentChatId();
    const node = button.closest('.bot-message');
    const oldId = node.dataset.docId;
    const question = node.previousElementSibling;
    const image = question?.dataset.image && lastImage?.chatId === chatId ? lastImage.data : null;

    node.remove();
    const ok = await streamReply(chatId, image);
    if (getCurrentChatId() !== chatId) return;
    if (ok && oldId) {
        await deleteDoc(doc(db, 'chats', chatId, 'messages', oldId)).catch(() => {});
    } else if (!ok && oldId) {
        $('chat-messages').querySelector('.bot-message[data-error]')?.before(node);
    }
};

// ========== MESSAGES ON SCREEN ==========

function actionsHTML(isError) {
    const copy = `<button class="msg-action msg-copy-btn" type="button" onclick="copyMessage(this)">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
        <span class="copy-label">Salin</span></button>`;
    return `<div class="msg-actions">${isError ? '' : copy}
        <button class="msg-action msg-regen-btn" type="button" onclick="regenerateReply(this)">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/></svg>
        <span>${isError ? 'Coba lagi' : 'Ulangi'}</span></button></div>`;
}

function addMessageToUI(sender, message, { image, error, docId } = {}) {
    const container = $('chat-messages');
    container.querySelector('.welcome-message')?.remove();

    const node = document.createElement('div');
    node.className = `message ${sender}-message`;
    node.dataset.raw = message;
    if (error) node.dataset.error = '1';
    if (docId) node.dataset.docId = docId;

    if (sender === 'bot') {
        node.innerHTML = `${BOT_AVATAR}<div class="msg-stack">
            <div class="message-content">${renderMarkdown(message)}</div>${actionsHTML(error)}</div>`;
    } else {
        if (image) node.dataset.image = '1';
        const picture = image ? `<img class="message-image" src="${escapeHtml(image)}" alt="gambar terkirim" />` : '';
        node.innerHTML = `<div class="message-content">${picture}<p>${escapeHtml(message).replace(/\n/g, '<br>')}</p></div>`;
    }

    container.appendChild(node);
    container.scrollTop = container.scrollHeight;
    return node;
}

function addTypingIndicator() {
    const container = $('chat-messages');
    const node = document.createElement('div');
    node.className = 'message bot-message typing-indicator-msg';
    node.innerHTML = `${BOT_AVATAR}<div class="message-content typing-content"><div class="typing-indicator">
        <div class="typing-dot"></div><div class="typing-dot"></div><div class="typing-dot"></div></div></div>`;
    container.appendChild(node);
    container.scrollTop = container.scrollHeight;
    return node;
}

window.copyMessage = async (button) => {
    const text = button.closest('.msg-stack').querySelector('.message-content').innerText.trim();
    if (!text) return;
    try {
        await navigator.clipboard.writeText(text);
    } catch (e) {
        return alert('Browser tidak mengizinkan menyalin.');
    }
    const label = button.querySelector('.copy-label');
    button.classList.add('copied');
    label.textContent = 'tersalin';
    setTimeout(() => {
        button.classList.remove('copied');
        label.textContent = 'Salin';
    }, 1400);
};

const WELCOME = `
    <div class="welcome-message">
        <div class="ebex-pet" role="button" tabindex="0" onclick="wakePet(this)" aria-label="Colek EBEX">
            <div class="pet-zzz"><span>z</span><span>z</span><span>z</span></div>
            <div class="pet-body"><img src="IMG_20241005_231150.jpg" alt="EBEX AI lagi bobok" /></div>
        </div>
        <h3>ebex lagi bobok</h3>
        <p>colek aja kalo butuh. males sih, tapi tetep gw bangun.</p>
        <p class="welcome-hint">ketik pesan atau kirim gambar buat bangunin gw.</p>
    </div>`;

// ========== FIRESTORE ==========

async function saveChatMessage(chatId, sender, message) {
    try {
        const ref = await addDoc(collection(db, 'chats', chatId, 'messages'), {
            sender,
            message,
            timestamp: serverTimestamp(),
            userId: currentUser.uid
        });

        if (sender === 'user') {
            await updateChatLastMessage(chatId, message);
            // The first user message becomes the chat title
            const snapshot = await getDocs(query(collection(db, 'chats', chatId, 'messages'), where('sender', '==', 'user')));
            if (snapshot.size === 1) {
                const title = message.length > 50 ? message.substring(0, 50) + '...' : message;
                await updateDoc(doc(db, 'chats', chatId), { title });
                if (getCurrentChatId() === chatId) $('chat-title').textContent = title;
                await loadAllChats();
            }
        }
        return ref.id;
    } catch (error) {
        console.warn('Could not save message', error);
        return null;
    }
}

window.loadChatMessages = async (chatId) => {
    const token = ++loadToken;
    activeRequest?.abort();
    const container = $('chat-messages');
    container.innerHTML = '';
    try {
        const snapshot = await getDocs(query(collection(db, 'chats', chatId, 'messages'), orderBy('timestamp', 'asc')));
        if (token !== loadToken) return;   // the user already opened another chat
        if (snapshot.empty) {
            container.innerHTML = WELCOME;
            return;
        }
        snapshot.forEach((item) => {
            const data = item.data();
            addMessageToUI(data.sender, data.message || '', { docId: item.id });
        });
    } catch (error) {
        console.warn('Could not load messages', error);
        if (token === loadToken) addMessageToUI('bot', 'gagal buka chat ini. cek internet terus coba lagi.', { error: true });
    }
};

window.createNewChat = async () => {
    const chatId = await createChat();
    if (chatId) await switchChat(chatId);
};
window.renameCurrentChat = renameCurrentChat;
window.deleteCurrentChat = async () => {
    const chatId = getCurrentChatId();
    if (chatId && window.deleteChat) await window.deleteChat(chatId);
};

// ========== IMAGE ATTACHMENT ==========

async function prepareImage(file) {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.85, 0.7, 0.5]) {
        const data = canvas.toDataURL('image/jpeg', quality);
        if (data.length < 2400000) return data;
    }
    throw new Error('image too large');
}

async function attachImage(file) {
    if (!file || !file.type.startsWith('image/')) return;
    try {
        pendingImage = await prepareImage(file);
        showImagePreview();
        $('chat-input').focus();
    } catch (error) {
        alert('Gambar ini tidak bisa dibaca. Coba format JPG atau PNG.');
    }
}

function showImagePreview() {
    $('image-preview').hidden = !pendingImage;
    if (pendingImage) $('image-preview-img').src = pendingImage;
    else $('image-input').value = '';
}

window.pickImage = () => $('image-input').click();
window.removeImage = () => {
    pendingImage = null;
    showImagePreview();
};

$('image-input').addEventListener('change', (event) => attachImage(event.target.files[0]));
$('chat-input').addEventListener('paste', (event) => {
    const file = [...event.clipboardData.files].find((f) => f.type.startsWith('image/'));
    if (file) {
        event.preventDefault();
        attachImage(file);
    }
});

// ========== INPUT, THEME, PET, APP INSTALL ==========

function resizeInput() {
    const input = $('chat-input');
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 140) + 'px';
}
$('chat-input').addEventListener('input', resizeInput);

function showThemeColor() {
    const dark = document.documentElement.dataset.theme === 'dark';
    document.querySelector('meta[name="theme-color"]').content = dark ? '#101728' : '#ffffff';
}
window.toggleTheme = () => {
    const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;
    storage.set('ebex_theme', theme);
    showThemeColor();
};
showThemeColor();

let petSleepTimer = null;
window.wakePet = (pet) => {
    const phrases = [
        'apaan sih ganggu bobok',
        'iya iya gw bangun...',
        'hoaaam~ ada apa?',
        'lima menit lagi napa',
        'gw lagi enak-enak tidur woy',
        'zzz— eh, colek-colek mulu'
    ];
    const caption = pet.closest('.welcome-message')?.querySelector('h3');
    pet.classList.remove('awake');
    void pet.offsetWidth;   // restart the animation on repeated taps
    pet.classList.add('awake');
    if (caption) {
        if (!caption.dataset.sleepText) caption.dataset.sleepText = caption.textContent;
        caption.textContent = phrases[Math.floor(Math.random() * phrases.length)];
    }
    clearTimeout(petSleepTimer);
    petSleepTimer = setTimeout(() => {
        pet.classList.remove('awake');
        if (caption) caption.textContent = caption.dataset.sleepText;
    }, 3000);
};

if ('serviceWorker' in navigator && (location.protocol === 'https:' || isLocal)) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
}
