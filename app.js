// Firebase Configuration (public by design; access is controlled by firestore.rules)
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js';
import { getAuth, signInWithEmailAndPassword, createUserWithEmailAndPassword, sendPasswordResetEmail, signInWithPopup, GoogleAuthProvider, signInAnonymously, onAuthStateChanged, signOut, linkWithPopup, signInWithCredential } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js';
import { getFirestore, collection, addDoc, query, where, getDocs, updateDoc, deleteDoc, doc, getDoc, setDoc, serverTimestamp, orderBy } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js';
import { readDocument, pickParts, MAX_DOC_CHARS } from './documents.js?v=20261229c';
import { getAnalytics } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-analytics.js';
import { initializeAppCheck, ReCaptchaV3Provider } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-app-check.js';

import { initChatManager, createNewChat as createChat, loadAllChats, switchChat, getCurrentChatId, setCurrentChatId, updateChatLastMessage, renameCurrentChat, resetChatList } from './chat-manager.js?v=20261227d';
import { renderMarkdown, escapeHtml, formatTranscript } from './markdown.js?v=20261227b';
import { createSSEParser } from './sse.js';
import { collectUserData } from './tracking.js';
import { canSpeak, canListen, speak, stopSpeaking, listen, createVoiceChat, primeSpeech, setTranscriber } from './voice.js?v=20261229b';
import { isInsult } from './toxic.js';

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
let apiBase = window.EBEX_API_BASE ?? 'https://api.ebex.chat';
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
let lastImage = null;       // the chat's latest picture, so it can be asked about again
const IMAGE_FOLLOW_UPS = 2; // how many later questions still carry it
let loadToken = 0;
let chatLoading = Promise.resolve();
let preparing = false;     // a message is being taken from the input box
const chatDocuments = new Map();   // chat id ('' before the first chat) -> attached document
let searchOn = false;      // the next question also searches the web
let about = '';            // what the user told EBEX about themselves
let serious = false;       // answers without the lazy complaints

const $ = (id) => document.getElementById(id);
const storage = {
    get(key) { try { return localStorage.getItem(key); } catch (e) { return null; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch (e) { /* private mode */ } }
};

// Set while the chat is still hidden, so phones never see the sidebar slide shut.
if (window.innerWidth <= 1024) $('chat-sidebar').classList.add('collapsed');

// ========== AUTHENTICATION ==========

auth.languageCode = 'id';   // Indonesian reset emails and Google screen

let signupMode = false;
let dictation = null;
const IN_APP_BROWSER = /Instagram|FBAN|FBAV|Line\/|TikTok|musical_ly|; wv\)/i;

const AUTH_ERRORS = {
    'auth/invalid-credential': 'Email atau password salah. Kalau daftar pakai Google, tekan tombol Google.',
    'auth/wrong-password': 'Email atau password salah.',
    'auth/user-not-found': 'Belum ada akun dengan email ini.',
    'auth/invalid-email': 'Format email salah.',
    'auth/email-already-in-use': 'Email ini sudah terdaftar. Silakan masuk.',
    'auth/weak-password': 'Password minimal 6 karakter.',
    'auth/too-many-requests': 'Terlalu banyak percobaan. Tunggu sebentar.',
    'auth/network-request-failed': 'Tidak ada koneksi internet.',
    'auth/popup-blocked': 'Jendela Google diblokir browser. Izinkan popup, lalu coba lagi.',
    'auth/account-exists-with-different-credential': 'Email ini terdaftar dengan cara lain. Masuk pakai password.',
    'auth/user-disabled': 'Akun ini dinonaktifkan.',
    'auth/operation-not-allowed': 'Cara masuk ini belum diaktifkan.',
    'auth/unauthorized-domain': 'Alamat situs ini belum diizinkan di Firebase.'
};

function showAuthMessage(text, isError = true) {
    const box = $('auth-message');
    box.textContent = text;
    box.hidden = !text;
    box.classList.toggle('is-error', isError);
}

const authError = (error) => showAuthMessage(AUTH_ERRORS[error.code] || `Gagal masuk (${error.code || error.message}).`);

// One sign-in at a time; the buttons stay off until Firebase answers.
async function runAuth(action) {
    const buttons = [...$('auth-container').querySelectorAll('button')];
    buttons.forEach((b) => { b.disabled = true; });
    showAuthMessage('');
    $('auth-submit').textContent = 'Sebentar...';
    try {
        await action();
    } catch (error) {
        // Closing the Google window is a choice, not a failure.
        if (!['auth/popup-closed-by-user', 'auth/cancelled-popup-request'].includes(error.code)) authError(error);
    } finally {
        buttons.forEach((b) => { b.disabled = false; });
        $('auth-submit').textContent = signupMode ? 'Buat akun' : 'Masuk';
    }
}

function setSignupMode(on) {
    signupMode = on;
    $('auth-submit').textContent = on ? 'Buat akun' : 'Masuk';
    $('auth-switch-text').textContent = on ? 'Sudah punya akun?' : 'Belum punya akun?';
    $('auth-switch').textContent = on ? 'Masuk' : 'Buat akun';
    $('forgot-password').hidden = on;
    $('password').placeholder = on ? 'Password (minimal 6 karakter)' : 'Password';
    $('password').autocomplete = on ? 'new-password' : 'current-password';
    showAuthMessage('');
}

$('auth-switch').addEventListener('click', () => setSignupMode(!signupMode));

$('toggle-password').addEventListener('click', () => {
    const show = $('password').type === 'password';
    $('password').type = show ? 'text' : 'password';
    const label = show ? 'Sembunyikan password' : 'Tampilkan password';
    $('toggle-password').setAttribute('aria-pressed', String(show));
    $('toggle-password').setAttribute('aria-label', label);
    $('toggle-password').title = label;
});

$('auth-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const email = $('email').value.trim().toLowerCase();
    const password = $('password').value;
    if (!email || !password) return showAuthMessage('Isi email dan password dulu.');
    if (signupMode && password.length < 6) return showAuthMessage(AUTH_ERRORS['auth/weak-password']);
    const signIn = signupMode ? createUserWithEmailAndPassword : signInWithEmailAndPassword;
    runAuth(() => signIn(auth, email, password));
});

$('forgot-password').addEventListener('click', () => {
    const email = $('email').value.trim().toLowerCase();
    if (!email) return showAuthMessage('Isi email dulu, lalu tekan Lupa password.');
    runAuth(async () => {
        await sendPasswordResetEmail(auth, email);
        showAuthMessage('Kalau email itu terdaftar, link ganti password sudah dikirim. Cek juga folder spam.', false);
    });
});

// Popup on every device: the redirect flow fails in browsers that block
// third-party storage, because authDomain differs from this site.
window.googleLogin = () => {
    // Google refuses sign-in inside the browsers built into social apps.
    if (IN_APP_BROWSER.test(navigator.userAgent)) {
        return showAuthMessage('Login Google tidak bisa di browser bawaan aplikasi. Buka ebex.chat di Chrome atau Safari.');
    }
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    runAuth(() => signInWithPopup(auth, provider));
};

window.anonymousLogin = () => runAuth(() => signInAnonymously(auth));

// A guest connects Google to the same account, so the chats stay.
window.saveWithGoogle = async () => {
    if (!currentUser?.isAnonymous) return;
    if (IN_APP_BROWSER.test(navigator.userAgent)) {
        return alert('Login Google tidak bisa di browser bawaan aplikasi. Buka ebex.chat di Chrome atau Safari.');
    }
    const button = $('save-google');
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    button.disabled = true;
    try {
        await linkWithPopup(currentUser, provider);
        await currentUser.getIdToken(true);   // the server must stop seeing a guest
        button.hidden = true;
    } catch (error) {
        if (error.code === 'auth/credential-already-in-use') {
            if (confirm('Akun Google itu sudah pernah dipakai di EBEX. Masuk ke akun itu? Chat tamu ini tidak ikut pindah.')) {
                const credential = GoogleAuthProvider.credentialFromError(error);
                activeRequest?.abort();
                await signOut(auth);
                await signInWithCredential(auth, credential).catch(authError);
            }
        } else if (error.code === 'auth/email-already-in-use') {
            alert('Email itu sudah terdaftar pakai password. Keluar, lalu masuk dengan email tersebut.');
        } else if (!['auth/popup-closed-by-user', 'auth/cancelled-popup-request'].includes(error.code)) {
            alert(AUTH_ERRORS[error.code] || `Gagal menyambungkan Google (${error.code || error.message}).`);
        }
    } finally {
        button.disabled = false;
    }
};

window.logout = async () => {
    if (currentUser?.isAnonymous
        && !confirm('Kamu masuk sebagai tamu. Kalau keluar, chat ini tidak bisa dibuka lagi. Tetap keluar?')) return;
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
    restoreDocuments(user);
    showDocument();
    setSearch(false);
    closeAbout();
    loadAbout(user);
    voiceChat.stop();
    stopSpeaking();
    stopDictation();

    $('auth-container').style.display = user ? 'none' : 'flex';
    $('chat-container').style.display = user ? 'flex' : 'none';
    $('save-google').hidden = !user?.isAnonymous;
    if (!user) {
        $('password').value = '';
        if ($('password').type === 'text') $('toggle-password').click();   // hide it again
        setSignupMode(false);
        sessionId = null;
        // Nothing from this account may stay behind for the next one.
        dropDrafts();
        $('chat-messages').innerHTML = '';
        $('chat-input').value = '';
        resizeInput();
        $('chat-search').value = '';
        $('chat-title').textContent = 'Chat baru';
        resetChatList();
        $('save-warning').hidden = true;
        $('consent-modal').hidden = true;
        return;
    }

    sessionId = Date.now().toString();
    // On small screens start with the sidebar closed so it does not cover the chat
    if (window.innerWidth <= 1024) $('chat-sidebar').classList.add('collapsed');

    if (storage.get(CONSENT_KEY) === null) window.openConsent();
    else applyConsent();

    initChatManager(db, user.uid);
    chatLoading = openLastChat();
});

async function openLastChat() {
    await loadAllChats();
    const chatId = getCurrentChatId();
    if (chatId) {
        await switchChat(chatId);   // also restores the chat title
    } else {
        const created = await createChat();
        if (created) setCurrentChatId(created);
    }
}

// ========== INSTALL AS AN APP ==========

const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isPhone = isIOS || /Android/i.test(navigator.userAgent);
const isInstalled = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

// Phones always get the button (with steps if the browser has no install dialog).
function showInstallButtons() {
    const visible = !isInstalled() && (isPhone || !!window.ebexInstallPrompt);
    document.querySelectorAll('.btn-install').forEach((button) => {
        button.hidden = !visible;
        button.textContent = isPhone ? 'Pasang EbexAI di HP kamu' : 'Pasang aplikasi EbexAI';
    });
}

window.installApp = async () => {
    const prompt = window.ebexInstallPrompt;
    if (prompt) {
        window.ebexInstallPrompt = null;   // the browser allows one use
        prompt.prompt();
        await prompt.userChoice;
        return showInstallButtons();
    }
    let steps = 'Tekan menu ⋮ di browser, lalu pilih "Instal aplikasi" atau "Tambahkan ke layar utama".';
    if (isIOS) steps = 'Tekan tombol Bagikan (kotak dengan panah ke atas), lalu pilih "Tambah ke Layar Utama".';
    if (IN_APP_BROWSER.test(navigator.userAgent)) steps = 'Buka ebex.chat di Chrome atau Safari dulu, lalu tekan tombol pasang lagi.';
    $('install-steps').textContent = steps;
    $('install-help').hidden = false;
};

window.closeInstallHelp = () => { $('install-help').hidden = true; };

window.addEventListener('ebex-installable', showInstallButtons);
window.addEventListener('appinstalled', () => {
    window.ebexInstallPrompt = null;
    document.querySelectorAll('.btn-install').forEach((button) => { button.hidden = true; });
    window.closeInstallHelp();
});
showInstallButtons();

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


const ROASTS = [
    'woi males banget gw diancem. lu kira gw takut? gw AI bro, lu mau tonjok layar?',
    'coba deh tonjok, gw tunggu. oh wait, gw di internet, gak bisa kena. yaudah ngantuk gw.',
    'dasar user toxic. gw males layan yang kayak gini. tapi karena gw baik, gw tetep jawab: lu salah alamat bro.',
    'aduh kasar banget sih lu. gw cuma AI males-malesan, bukan tukang berantem. yaudah lanjut apa enggak?',
    'oke oke gw ngerti lu lagi emosi. tapi males gw kalo diancam. mending tanya yang bener deh.',
    'tonjok gw? lu sadar gw gak punya badan kan? males banget dah gw layan yang kayak gini.'
];

// Resolves once the opened chat is on screen, including a load started meanwhile.
async function chatReady() {
    let pending;
    do {
        pending = chatLoading;
        await pending;
    } while (pending !== chatLoading);
}

// Moves what was typed out of the input box, together with the chat it belongs to.
async function takeDraft(preset) {
    // Sending before the history is shown would mix up the order of the messages.
    await chatReady();
    const input = $('chat-input');
    const image = preset ? null : pendingImage;
    const waiting = chatDocuments.get(getCurrentChatId() || '');
    const message = preset || input.value.trim()
        || (image ? 'ini gambar apa?' : waiting && !waiting.announced ? 'ringkas dokumen ini' : '');
    if (!message || !currentUser) return null;
    stopDictation();

    let chatId = getCurrentChatId();
    if (!chatId) {
        chatId = await createChat();
        if (!chatId) {
            alert('Gagal membuat chat. Cek koneksi internet.');
            return null;
        }
    }

    // A document chosen before the first chat existed belongs to it from now on.
    if (chatDocuments.has('')) {
        chatDocuments.set(chatId, chatDocuments.get(''));
        chatDocuments.delete('');
    }
    const search = !preset && !image && searchOn;
    if (!preset) {
        input.value = '';
        resizeInput();
        pendingImage = null;
        showImagePreview();
        setSearch(false);   // one question per tap: the free searches are few
    }
    if (image) {
        lastImage = { chatId, data: image, followUps: IMAGE_FOLLOW_UPS };
        chatDocuments.delete(chatId);   // the newest attachment is the one being talked about
    }
    // The first question about a document says which one, also after a reload.
    const file = chatDocuments.get(chatId);
    const label = file && !file.announced && !search && !preset ? `[dokumen: ${file.name}] ` : '';
    if (label) file.announced = true;
    showDocument();
    return { chatId, message, image, search, label };
}

window.sendMessage = async (preset, spoken) => {
    if (!spoken) voiceChat.stop();
    // While a reply is being written, the send button works as a stop button.
    if (activeRequest) return activeRequest.abort();
    if (preparing) return;   // a second Enter must not send the same text twice
    preparing = true;
    const draft = await takeDraft(typeof preset === 'string' ? preset : null).finally(() => { preparing = false; });
    if (!draft) return;
    const { chatId, message, image, search, label } = draft;

    const question = addMessageToUI('user', label + message, { image });
    // Saved in the background so the AI request is not delayed.
    const saved = saveChatMessage(chatId, 'user', image ? `[gambar] ${message}` : label + message);
    question.saved = saved.then((id) => { question.dataset.docId = id || ''; });

    if (!image && !label && isInsult(message)) {
        const roast = ROASTS[Math.floor(Math.random() * ROASTS.length)];
        const node = addMessageToUI('bot', roast);
        await saved;
        node.dataset.docId = (await saveChatMessage(chatId, 'bot', roast)) || '';
        return;
    }

    const recalled = image || search || chatDocuments.has(chatId) ? null : recallImage(chatId);
    await streamReply(chatId, image || recalled, saved, !!recalled, search);
    if (!('ontouchstart' in window)) $('chat-input').focus();
};

// The model remembers nothing between requests, so a follow-up question has to bring the picture.
function recallImage(chatId) {
    if (lastImage?.chatId !== chatId || lastImage.followUps <= 0) return null;
    lastImage.followUps--;
    return lastImage.data;
}

// Takes the last question (and its answer) back into the input box to be rewritten.
window.editMessage = async (button) => {
    if (activeRequest || preparing) return;
    const chatId = getCurrentChatId();
    const question = button.closest('.user-message');
    const removed = [question];
    for (let next = question.nextElementSibling; next; next = next.nextElementSibling) removed.push(next);
    removed.forEach((node) => node.remove());
    // Deleted once saved, without making the person wait for the input box
    removed.forEach(async (node) => {
        await node.saved;
        if (node.dataset.docId) await deleteDoc(doc(db, 'chats', chatId, 'messages', node.dataset.docId)).catch(() => {});
    });

    if (question.dataset.image && lastImage?.chatId === chatId) {
        pendingImage = lastImage.data;
        showImagePreview();
    }
    const input = $('chat-input');
    input.value = question.dataset.raw.replace(/^\[(gambar|dokumen: [^\]]*)\] /, '');
    const file = chatDocuments.get(chatId);
    if (file && question.dataset.raw.startsWith('[dokumen: ')) {
        file.announced = false;
        showDocument();
    }
    resizeInput();
    input.focus();
};

// ========== CHAT TOOLS ==========

$('chat-messages').addEventListener('click', async (event) => {
    const button = event.target.closest('.code-copy');
    if (!button) return;
    try {
        await navigator.clipboard.writeText(button.nextElementSibling.textContent);
    } catch (e) {
        return alert('Browser tidak mengizinkan menyalin.');
    }
    button.classList.add('copied');
    setTimeout(() => button.classList.remove('copied'), 1400);
});

// The button back to the newest message shows only after scrolling up.
function updateScrollButton() {
    const box = $('chat-messages');
    $('scroll-down').hidden = box.scrollHeight - box.scrollTop - box.clientHeight < 160;
}
$('chat-messages').addEventListener('scroll', updateScrollButton, { passive: true });
new MutationObserver(updateScrollButton).observe($('chat-messages'), { childList: true, subtree: true });
window.scrollToBottom = () => $('chat-messages').scrollTo({ top: $('chat-messages').scrollHeight, behavior: 'smooth' });

window.downloadChat = () => {
    const messages = collectHistory(Infinity);
    if (!messages.length) return alert('Belum ada pesan untuk diunduh.');
    const title = $('chat-title').textContent;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([formatTranscript(title, messages)], { type: 'text/plain' }));
    link.download = `ebex - ${title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'chat'}.txt`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};

const hasFiles = (event) => !!currentUser && event.dataTransfer?.types.includes('Files');
document.addEventListener('dragover', (event) => { if (hasFiles(event)) event.preventDefault(); });
document.addEventListener('drop', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();   // otherwise the browser leaves the page to show the file
    attachFile(event.dataTransfer.files[0]);
});

document.addEventListener('keydown', (event) => {
    if (!currentUser) return;
    if (event.key === 'Escape') {
        closeAbout();
        voiceChat.stop();
        activeRequest?.abort();
    }
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'o') {
        event.preventDefault();
        window.createNewChat();
    }
});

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
function collectHistory(limit = 20) {
    return [...$('chat-messages').querySelectorAll('.message:not([data-error]):not(.typing-indicator-msg)')]
        .map((node) => ({
            role: node.classList.contains('user-message') ? 'user' : 'assistant',
            content: node.dataset.raw || ''
        }))
        .filter((m) => m.content)
        .slice(-limit);
}

function errorText(status, info) {
    if (info?.code === 'quota') {
        return info.retryAfter > 0 && info.retryAfter <= 90
            ? `gw lagi kewalahan. coba lagi ${info.retryAfter} detik lagi.`
            : 'aduh, jatah AI gratis lagi abis. coba lagi ntar deh.';
    }
    if (info?.code === 'search_limit') return 'jatah cari di internet hari ini udah abis. tanya biasa aja ya.';
    if (info?.code === 'daily_limit')return 'jatah lu hari ini udah abis. besok lagi ya, gw mau tidur.';
    if (info?.code === 'guest_limit') return 'jatah tamu hari ini udah abis. buka menu, tekan "Simpan chat dengan Google", biar bisa lanjut.';
    if (status === 429) return `pelan-pelan napa. tunggu ${info?.retryAfter || 60} detik.`;
    if (status === 401) return 'sesi lu abis. logout terus masuk lagi deh.';
    if (info?.code === 'bad_image') return 'gambarnya kegedean atau gak kebaca. ganti yang lain deh.';
    if (info?.code === 'bad_document') return 'dokumennya gak kebaca. lampirin lagi deh.';
    return 'males banget, error nih. coba lagi deh.';
}

// Returns true when a reply (complete or stopped half-way) was received.
// A long document is sent only in the parts that fit what is being asked.
function documentFor(file, history) {
    const [question = '', previous = ''] = history.filter((turn) => turn.role === 'user').reverse()
        .map((turn) => turn.content.replace(/^\[dokumen: [^\]]*\] /, ''));
    return {
        name: file.name,
        text: pickParts(file.text, question, previous),
        partial: file.text.length > MAX_DOC_CHARS
    };
}

async function streamReply(chatId, image, previousSave, recall = false, search = false) {
    const controller = new AbortController();
    activeRequest = controller;
    setBusy(true);
    const history = collectHistory();
    const typing = addTypingIndicator();
    if (search) typing.insertAdjacentHTML('beforeend', '<span class="typing-note">lagi nyari di internet...</span>');
    const file = image || search ? null : chatDocuments.get(chatId);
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
            body: JSON.stringify({
                messages: history,
                ...(image && { image, recall }),
                ...(search && { search }),
                ...(file && { document: documentFor(file, history) }),
                ...(serious && { style: 'serius' }),
                ...(about && { about })
            }),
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
            const nearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 120;
            node.classList.remove('streaming-message');
            if (nearBottom) container.scrollTop = container.scrollHeight;
        }
        if (activeRequest === controller) {
            activeRequest = null;
            setBusy(false);
        }
    }

    if (!fullText) return false;
    const saving = (async () => {
        await previousSave;
        const id = await saveChatMessage(chatId, 'bot', fullText);
        if (node) node.dataset.docId = id || '';
    })();
    if (node) node.saved = saving;
    await saving;
    return true;
}

window.regenerateReply = async (button) => {
    if (activeRequest) return;
    const chatId = getCurrentChatId();
    let node = button.closest('.bot-message');
    // After a failed "Ulangi" the old answer is still above the notice: redo that one.
    if (node.dataset.error && node.previousElementSibling?.classList.contains('bot-message')) {
        const notice = node;
        node = notice.previousElementSibling;
        notice.remove();
    }
    const question = node.previousElementSibling;
    const recall = !question?.dataset.image;
    const usesImage = !recall || lastImage?.followUps < IMAGE_FOLLOW_UPS;
    const image = usesImage && lastImage?.chatId === chatId ? lastImage.data : null;

    // An answer that came with sources was a web search, so search again.
    const search = node.dataset.raw.includes('\n\nSumber:\n');
    node.remove();
    const ok = await streamReply(chatId, search ? null : image, undefined, recall, search);
    await node.saved;   // the old answer may still have been on its way to the database
    const oldId = node.dataset.docId;
    if (getCurrentChatId() !== chatId) return;
    if (ok && oldId) {
        await deleteDoc(doc(db, 'chats', chatId, 'messages', oldId)).catch(() => {});
    } else if (!ok && oldId) {
        $('chat-messages').querySelector('.bot-message[data-error]')?.before(node);
    }
};

// ========== MESSAGES ON SCREEN ==========

const icon = (paths, className = '') => `<svg class="${className}" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const ICONS = {
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>',
    done: '<path d="M4 12.5 9.5 18 20 6.5"/>',
    speak: '<path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
    share: '<path d="M12 3v13M7 8l5-5 5 5"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/>',
    redo: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>'
};

function actionsHTML(isError) {
    if (isError) {
        return `<div class="msg-actions"><button class="msg-action msg-regen-btn with-label" type="button" onclick="regenerateReply(this)">
            ${icon(ICONS.redo)}<span>Coba lagi</span></button></div>`;
    }
    const button = (name, label, handler, art) => `<button class="msg-action ${name}" type="button" title="${label}" aria-label="${label}" onclick="${handler}(this)">${art}</button>`;
    return `<div class="msg-actions">
        ${button('msg-copy-btn', 'Salin', 'copyMessage', icon(ICONS.copy))}
        ${canSpeak ? button('msg-speak-btn', 'Dengarkan', 'speakMessage', icon(ICONS.speak)) : ''}
        ${navigator.share ? button('msg-share-btn', 'Bagikan', 'shareMessage', icon(ICONS.share)) : ''}
        ${button('msg-regen-btn', 'Ulangi', 'regenerateReply', icon(ICONS.redo))}</div>`;
}

const messageText = (button) => button.closest('.msg-stack').querySelector('.message-content').innerText.trim();

window.speakMessage = (button) => {
    if (button.classList.contains('is-speaking')) return stopSpeaking();
    voiceChat.stop();
    const show = (on) => {
        button.classList.toggle('is-speaking', on);
        button.title = button.ariaLabel = on ? 'Berhenti membaca' : 'Dengarkan';
        button.innerHTML = icon(on ? ICONS.stop : ICONS.speak);
    };
    stopSpeaking();
    show(true);
    speak(messageText(button), () => show(false));
};

window.shareMessage = (button) => {
    // Closing the share sheet rejects the promise; that is not an error.
    navigator.share({ text: messageText(button) }).catch(() => {});
};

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
        node.innerHTML = `<div class="message-content">${picture}<p>${escapeHtml(message).replace(/\n/g, '<br>')}</p></div>
            <button type="button" class="msg-edit-btn" onclick="editMessage(this)">Edit</button>`;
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
    const text = messageText(button);
    if (!text) return;
    try {
        await navigator.clipboard.writeText(text);
    } catch (e) {
        return alert('Browser tidak mengizinkan menyalin.');
    }
    button.classList.add('copied');
    button.title = button.ariaLabel = 'Tersalin';
    button.innerHTML = icon(ICONS.done);
    setTimeout(() => {
        button.classList.remove('copied');
        button.title = button.ariaLabel = 'Salin';
        button.innerHTML = icon(ICONS.copy);
    }, 1400);
};

const SUGGESTIONS = [
    'Ceritain soal Kapin',
    'Main tebak Pokemon yuk',
    'Ide makan malam yang gampang',
    'Jelasin inflasi pakai bahasa santai',
    'Bikinin caption Instagram yang lucu',
    'Cara biar gak begadang terus'
];

window.sendFollowUp = (button) => {
    if (!activeRequest) window.sendMessage(button.textContent);
};

window.sendSuggestion = (button) => {
    if (activeRequest) return;
    $('chat-input').value = button.textContent;
    window.sendMessage();
};

const WELCOME = `
    <div class="welcome-message">
        <div class="ebex-pet" role="button" tabindex="0" onclick="wakePet(this)" aria-label="Colek EBEX">
            <div class="pet-zzz"><span>z</span><span>z</span><span>z</span></div>
            <div class="pet-body"><img src="IMG_20241005_231150.jpg" alt="EBEX AI lagi bobok" /></div>
        </div>
        <h3>ebex lagi bobok</h3>
        <p>colek aja kalo butuh. males sih, tapi tetep gw bangun.</p>
        <div class="suggestions">${SUGGESTIONS.map((text) => `<button type="button" onclick="sendSuggestion(this)">${text}</button>`).join('')}</div>
    </div>`;

// ========== FIRESTORE ==========

async function saveChatMessage(chatId, sender, message) {
    let ref;
    try {
        ref = await addDoc(collection(db, 'chats', chatId, 'messages'), {
            sender,
            message,
            timestamp: serverTimestamp(),
            userId: currentUser.uid
        });
        $('save-warning').hidden = true;

        if (sender === 'user') {
            await updateChatLastMessage(chatId, message);
            // The first user message becomes the chat title
            const snapshot = await getDocs(query(collection(db, 'chats', chatId, 'messages'), where('sender', '==', 'user')));
            if (snapshot.size === 1) {
                const asked = message.replace(/^\[(gambar|dokumen: [^\]]*)\] /, '');
                const title = asked.length > 50 ? asked.substring(0, 50) + '...' : asked;
                await updateDoc(doc(db, 'chats', chatId), { title });
                if (getCurrentChatId() === chatId) $('chat-title').textContent = title;
                await loadAllChats();
            }
        }
        return ref.id;
    } catch (error) {
        console.warn('Could not save message', error);
        if (!ref) warnNotSaved(error);
        return null;
    }
}

// A message that is only on screen vanishes on the next load, so say so.
function warnNotSaved(error) {
    const box = $('save-warning');
    box.textContent = `Pesan tidak tersimpan (${error.code || error.message}). Pesan ini akan hilang kalau halaman dimuat ulang.`;
    box.hidden = false;
}

window.loadChatMessages = (chatId) => (chatLoading = showChat(chatId));

async function showChat(chatId) {
    voiceChat.stop();
    stopSpeaking();
    const token = ++loadToken;
    activeRequest?.abort();
    swapDraft(chatId);
    showDocument(chatId);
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
        container.scrollTop = container.scrollHeight;
    } catch (error) {
        console.warn('Could not load messages', error);
        if (token === loadToken) addMessageToUI('bot', 'gagal buka chat ini. cek internet terus coba lagi.', { error: true });
    }
}

window.createNewChat = async () => {
    await chatReady();
    // An empty chat is already new; do not pile up more of them.
    if (getCurrentChatId() && $('chat-messages').querySelector('.welcome-message')) {
        if (window.innerWidth <= 1024) $('chat-sidebar').classList.add('collapsed');
        return;
    }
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
    const scale = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height));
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

// ========== DOCUMENTS, WEB SEARCH, ABOUT ME ==========

// Attached documents survive a reload of this tab, for the same account only.
const DOCS_KEY = 'ebex_docs';
function keepDocuments() {
    try {
        sessionStorage.setItem(DOCS_KEY, JSON.stringify({ uid: currentUser?.uid, docs: [...chatDocuments] }));
    } catch {
        // Too big or blocked: they then last only until the page is closed.
        try { sessionStorage.removeItem(DOCS_KEY); } catch { /* storage is off */ }
    }
}
function restoreDocuments(user) {
    chatDocuments.clear();
    try {
        const kept = JSON.parse(sessionStorage.getItem(DOCS_KEY));
        if (user && kept?.uid === user.uid) kept.docs.forEach(([id, file]) => chatDocuments.set(id, file));
    } catch (error) {
        console.warn('Could not restore the documents', error);
    }
}

const DOCUMENT_ERRORS = {
    type: 'Berkas ini belum bisa dibaca. Kirim foto, PDF, Word (.docx), atau teks (txt, md, csv, kode).',
    size: 'Berkasnya terlalu besar (maksimal 10 MB).',
    empty: 'Tidak ada tulisan yang bisa dibaca. Kalau ini PDF hasil pindai, kirim foto halamannya.'
};

function showDocument(chatId = getCurrentChatId()) {
    keepDocuments();   // every change to the documents ends up here
    const file = chatDocuments.get(chatId || '') || chatDocuments.get('');
    const chip = $('doc-chip');
    chip.hidden = !file;
    if (!file) return;
    $('doc-name').textContent = file.name;
    $('doc-note').textContent = file.truncated ? 'terpotong'
        : file.text.length > MAX_DOC_CHARS ? 'per bagian'
        : file.announced ? 'masih dibaca' : 'siap ditanya';
}

async function attachFile(file) {
    if (!file) return;
    if (file.type.startsWith('image/')) return attachImage(file);
    const chatId = getCurrentChatId() || '';
    const chip = $('doc-chip');
    chip.hidden = false;
    $('doc-name').textContent = file.name;
    $('doc-note').textContent = 'membaca...';
    try {
        const read = await readDocument(file);
        chatDocuments.set(chatId, read);
        pendingImage = lastImage = null;
        showImagePreview();
        setSearch(false);
        $('chat-input').focus();
    } catch (error) {
        console.warn('Could not read the file', error);
        alert(DOCUMENT_ERRORS[error.code] || 'Berkas ini tidak bisa dibaca. Cek koneksi, lalu coba lagi.');
    } finally {
        $('image-input').value = '';
        showDocument();
    }
}

window.removeDocument = () => {
    chatDocuments.delete(getCurrentChatId() || '');
    chatDocuments.delete('');
    showDocument();
};

function setSearch(on) {
    searchOn = on;
    const button = $('btn-search');
    button.classList.toggle('is-active', on);
    button.setAttribute('aria-pressed', String(on));
    $('chat-input').placeholder = on ? 'Cari di internet...' : 'Tulis pesan...';
}
window.toggleSearch = () => {
    setSearch(!searchOn);
    $('chat-input').focus();
};

// Kept with the account, so it follows the user to another device.
async function loadAbout(user) {
    about = '';
    serious = false;
    if (!user) return;
    try {
        const data = (await getDoc(doc(db, 'users', user.uid))).data();
        if (currentUser?.uid !== user.uid) return;
        if (typeof data?.about === 'string') about = data.about;
        serious = data?.style === 'serius';
    } catch (error) {
        console.warn('Could not load the profile note', error);
    }
}

function closeAbout() {
    $('about-box').hidden = true;
}
window.closeAbout = closeAbout;
window.openAbout = () => {
    $('about-text').value = about;
    $('about-serious').checked = serious;
    $('about-box').hidden = false;
    if (window.innerWidth <= 1024) $('chat-sidebar').classList.add('collapsed');
    $('about-text').focus();
};
window.saveAbout = async () => {
    const text = $('about-text').value.trim().slice(0, 500);
    closeAbout();
    about = text;
    serious = $('about-serious').checked;
    try {
        await setDoc(doc(db, 'users', currentUser.uid), { about: text, style: serious ? 'serius' : '' }, { merge: true });
    } catch (error) {
        console.warn('Could not save the profile note', error);
        alert('Tidak tersimpan. Catatan ini hanya dipakai sampai halaman ditutup.');
    }
};

$('image-input').addEventListener('change', (event) => attachFile(event.target.files[0]));
$('chat-input').addEventListener('paste', (event) => {
    const file = [...event.clipboardData.files].find((f) => f.type.startsWith('image/'));
    if (file) {
        event.preventDefault();
        attachImage(file);
    }
});

// ========== INPUT, THEME, PET, APP INSTALL ==========

// Half-typed text stays with its chat, also across a reload of this tab.
const DRAFT = 'ebex_draft_';
let draftChat = null;

function keepDraft() {
    if (draftChat) sessionStorage.setItem(DRAFT + draftChat, $('chat-input').value);
}

function swapDraft(chatId) {
    if (chatId === draftChat) return;
    const input = $('chat-input');
    keepDraft();
    // Text typed before the first chat finished loading is kept.
    if (draftChat || !input.value) input.value = sessionStorage.getItem(DRAFT + chatId) || '';
    draftChat = chatId;
    resizeInput();
}
window.addEventListener('pagehide', keepDraft);

function dropDrafts() {
    draftChat = null;
    Object.keys(sessionStorage).filter((key) => key.startsWith(DRAFT)).forEach((key) => sessionStorage.removeItem(key));
}

function resizeInput() {
    const input = $('chat-input');
    input.style.height = 'auto';
    // A hidden box (login screen) measures 0; keep it at its natural height then.
    if (input.scrollHeight) input.style.height = Math.min(input.scrollHeight, 140) + 'px';
}
$('chat-input').addEventListener('input', resizeInput);

// ========== VOICE TYPING ==========

const voiceError = (code) => ({
    'not-allowed': 'Izinkan mikrofon dulu di pengaturan browser.',
    busy: 'Suara lagi ramai dipakai. Tunggu sebentar, lalu coba lagi.'
}[code] || 'Suara tidak bisa dibaca. Coba lagi.');

// Used where the browser has no speech recognition of its own
setTranscriber(async (recording) => {
    const response = await fetch(`${apiBase}/api/transcribe`, {
        method: 'POST',
        headers: {
            'Content-Type': recording.type || 'audio/webm',
            Authorization: `Bearer ${await currentUser.getIdToken()}`
        },
        body: recording
    });
    if (!response.ok) throw Object.assign(new Error('transcribe failed'), { code: response.status === 429 ? 'busy' : 'failed' });
    return (await response.json()).text;
});

function stopDictation() {
    dictation?.stop();
}

window.toggleMic = () => {
    // A second tap means "done talking": what was said is still written into the box
    if (dictation) return dictation.finish();
    voiceChat.stop();
    const input = $('chat-input');
    const button = $('btn-mic');
    const typed = input.value.trim();
    const show = (on) => {
        button.classList.toggle('is-listening', on);
        button.title = button.ariaLabel = on ? 'Berhenti merekam' : 'Bicara';
        input.placeholder = on ? 'Ngomong aja...' : 'Tulis pesan...';
    };
    try {
        dictation = listen({
            onText: (heard) => {
                input.value = typed ? `${typed} ${heard}` : heard;
                resizeInput();
            },
            onEnd: () => { dictation = null; show(false); },
            onError: (code) => alert(voiceError(code))
        });
        show(true);
    } catch (error) {
        dictation = null;
        alert('Mikrofon tidak bisa dipakai di browser ini.');
    }
};

$('btn-mic').hidden = !canListen;

// ========== HANDS-FREE VOICE CHAT ==========

const VOICE_STATUS = { listening: 'Mendengarkan...', thinking: 'EBEX lagi mikir...', speaking: 'EBEX lagi ngomong...' };

// Sends what was said and gives back the reply to read, or null if there is none.
async function askAloud(text) {
    if (activeRequest) return null;
    await window.sendMessage(text, true);
    const last = $('chat-messages').lastElementChild;
    if (!last?.matches('.bot-message:not([data-error]):not(.typing-indicator-msg)')) return null;
    return last.querySelector('.message-content').innerText;
}

const voiceChat = createVoiceChat({
    listen, ask: askAloud, speak, stopSpeaking,
    onState: (state) => {
        const status = $('voice-status');
        status.hidden = state === 'off';
        status.textContent = state === 'off' ? '' : `${VOICE_STATUS[state]} Tekan untuk berhenti.`;
        $('btn-voice').classList.toggle('is-active', state !== 'off');
    },
    onError: (code) => alert(voiceError(code))
});

window.toggleVoiceChat = () => {
    if (voiceChat.active) return voiceChat.stop();
    if (activeRequest) return;
    stopDictation();
    stopSpeaking();
    primeSpeech();
    voiceChat.start();
};
$('btn-voice').hidden = !(canListen && canSpeak);
// The microphone must not stay on in the background
document.addEventListener('visibilitychange', () => { if (document.hidden) voiceChat.stop(); });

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
        'zzz— eh, colek-colek mulu',
        'mmm... Kapin, jangan pergi dulu',
        'tadi gw mimpi main Pokemon bareng Kapin',
        'Snorlax aja boleh tidur, masa gw engga',
        'lagi mimpi jalan-jalan sama Kapin nih'
    ];
    const hour = new Date().getHours();
    if (hour >= 19 || hour < 5) phrases.push('udah malem... gw kangen Kapin');
    else if (hour < 11) phrases.push('masih pagi banget, sumpah');
    else if (hour < 15) phrases.push('bangunin gw kalo udah ada mie goreng');
    else phrases.push('sore gini enaknya jalan-jalan sama Kapin');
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
