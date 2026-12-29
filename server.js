// EbexAI server: verifies the user, then streams the AI answer. Keys stay here.
// It can also serve the website itself, so one server is enough on a VPS.
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { buildTargets, openStream } = require('./lib/ai');
const { createVerifier } = require('./lib/auth');
const { buildConversation, BadRequest } = require('./lib/chat');
const { createLimiter } = require('./lib/limit');
const { searchTargets, createAnswerFilter } = require('./lib/search');
const { transcribe, extensionFor } = require('./lib/transcribe');

// Only these files are ever served, so .env and source code stay private.
const PUBLIC_FILES = [
    'index.html', 'dashboard.html', 'styles.css', 'app.js', 'chat-manager.js',
    'tracking.js', 'markdown.js', 'sse.js', 'voice.js', 'documents.js', 'toxic.js','privacy.html', 'sw.js', 'manifest.webmanifest',
    'IMG_20241005_231150.jpg', 'icons/icon-192.png', 'icons/icon-512.png',
    'icons/icon-maskable-512.png', 'icons/screen-hp.jpg', 'icons/screen-laptop.jpg'
];

function loadEnv(file) {
    if (!fs.existsSync(file)) return;
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        const trimmed = line.trim();
        const eq = trimmed.indexOf('=');
        if (!trimmed || trimmed.startsWith('#') || eq === -1) continue;
        const key = trimmed.slice(0, eq).trim();
        const value = trimmed.slice(eq + 1).trim().replace(/^(["'])(.*)\1$/, '$2');
        if (key && process.env[key] === undefined) process.env[key] = value;
    }
}

function createApp({ env = process.env, verifyToken, fetchImpl, log = console } = {}) {
    const verify = verifyToken || createVerifier(env.FIREBASE_PROJECT_ID || 'ebex-7fc7b');
    const perIp = createLimiter({ windowMs: 60000, max: Number(env.RATE_PER_IP) || 30 });
    const perUser = createLimiter({ windowMs: 60000, max: Number(env.RATE_PER_USER) || 8 });
    const perDay = createLimiter({ windowMs: 86400000, max: Number(env.DAILY_PER_USER) || 80 });
    const guestPerIp = createLimiter({ windowMs: 86400000, max: Number(env.GUEST_DAILY_PER_IP) || 15 });
    const guestTotal = createLimiter({ windowMs: 86400000, max: Number(env.GUEST_DAILY_TOTAL) || 50 });

    // Groq gives about a hundred free web searches a day per model, so they are rationed
    const searchDay = createLimiter({ windowMs: 86400000, max: Number(env.DAILY_SEARCH_PER_USER) || 10 });
    const searchTotal = createLimiter({ windowMs: 86400000, max: Number(env.DAILY_SEARCH_TOTAL) || 90 });
    const guestSearchPerIp = createLimiter({ windowMs: 86400000, max: Number(env.GUEST_DAILY_SEARCH_PER_IP) || 3 });
    const guestSearchTotal = createLimiter({ windowMs: 86400000, max: Number(env.GUEST_DAILY_SEARCH_TOTAL) || 20 });

    // Recordings have their own allowance, so talking does not use up the chat limit
    const voiceMinute = createLimiter({ windowMs: 60000, max: Number(env.VOICE_PER_USER) || 12 });
    const voiceDay = createLimiter({ windowMs: 86400000, max: Number(env.DAILY_VOICE_PER_USER) || 150 });
    const guestVoicePerIp = createLimiter({ windowMs: 86400000, max: Number(env.GUEST_DAILY_VOICE_PER_IP) || 30 });
    const guestVoiceTotal = createLimiter({ windowMs: 86400000, max: Number(env.GUEST_DAILY_VOICE_TOTAL) || 150 });

    const origins = (env.ALLOWED_ORIGINS ||
        'https://ebex.chat,https://www.ebex.chat,http://localhost:3000,http://127.0.0.1:3000,http://localhost:3001')
        .split(',').map((s) => s.trim()).filter(Boolean);

    const app = express();
    app.disable('x-powered-by');
    app.set('trust proxy', 1);
    app.use((req, res, next) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
        res.setHeader('X-Frame-Options', 'DENY');
        next();
    });

    app.get('/api/health', (req, res) => res.json({ ok: true }));

    // A request from the page this server itself serves is always allowed.
    const corsCheck = cors((req, cb) => {
        const origin = req.headers.origin;
        let sameHost = false;
        try { sameHost = !!origin && new URL(origin).host === req.headers.host; } catch (e) { /* bad origin */ }
        if (!origin || sameHost || origins.includes(origin)) return cb(null, { origin: true });
        return cb(new Error('Origin not allowed by CORS'));
    });

    function tooMany(res, retryAfter, code) {
        if (retryAfter) res.setHeader('Retry-After', retryAfter);
        return res.status(429).json({ error: 'Too many requests', code, retryAfter });
    }

    const requireUser = (minuteLimit) => async (req, res, next) => {
        const ip = perIp(req.ip || 'unknown');
        if (!ip.allowed) return tooMany(res, ip.retryAfter, 'slow_down');
        const match = /^Bearer (.+)$/.exec(req.headers.authorization || '');
        if (!match) return res.status(401).json({ error: 'Login required', code: 'auth' });
        try {
            ({ uid: req.uid, guest: req.guest } = await verify(match[1]));
        } catch (error) {
            return res.status(401).json({ error: 'Login expired', code: 'auth' });
        }
        const minute = minuteLimit(req.uid);
        if (!minute.allowed) return tooMany(res, minute.retryAfter, 'slow_down');
        next();
    };

    app.options('/api/chat', corsCheck);
    // Auth runs before the body parser so strangers cannot make us parse large uploads.
    app.post('/api/chat', corsCheck, requireUser(perUser), express.json({ limit: '3mb' }), async (req, res) => {
        let conversation;
        try {
            conversation = buildConversation(req.body);
        } catch (error) {
            if (error instanceof BadRequest) return res.status(400).json({ error: error.message, code: error.code });
            throw error;
        }

        const all = buildTargets(env, { vision: conversation.vision });
        const targets = conversation.search ? searchTargets(all) : all;
        if (!targets.length) return res.status(500).json({ error: 'Server is missing GROQ_API_KEY' });

        const day = perDay(req.uid);
        if (!day.allowed) return tooMany(res, day.retryAfter, 'daily_limit');
        if (req.guest) {
            // The shared total is only counted once this address is within its own limit
            let allowance = guestPerIp(req.ip || 'unknown');
            if (allowance.allowed) allowance = guestTotal('all');
            if (!allowance.allowed) return tooMany(res, allowance.retryAfter, 'guest_limit');
        }
        if (conversation.search) {
            // In order, so the shared total only counts people who are within their own limit
            const checks = [() => searchDay(req.uid),
                ...(req.guest ? [() => guestSearchPerIp(req.ip || 'unknown'), () => guestSearchTotal('all')] : []),
                () => searchTotal('all')];
            for (const check of checks) {
                const allowance = check();
                if (!allowance.allowed) return tooMany(res, allowance.retryAfter, 'search_limit');
            }
        }

        // Stop paying for tokens when the user presses Stop or closes the page.
        const abort = new AbortController();
        res.on('close', () => abort.abort());

        let result = await openStream({
            targets, messages: conversation.messages, signal: abort.signal, fetchImpl, log
        });
        // "recall" marks an earlier picture sent along again. If it cannot be looked at,
        // the new question is still worth answering without it.
        if (!result.ok && conversation.vision && req.body.recall === true && !abort.signal.aborted) {
            result = await openStream({
                targets: buildTargets(env),
                messages: buildConversation({ messages: req.body.messages, about: req.body.about, style: req.body.style }).messages,
                signal: abort.signal, fetchImpl, log
            });
        }
        if (abort.signal.aborted) return;
        if (!result.ok) {
            if (result.status === 429) return tooMany(res, result.retryAfter, 'quota');
            return res.status(502).json({ error: 'Upstream AI error', code: 'upstream' });
        }

        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('X-Accel-Buffering', 'no');
        const body = Readable.fromWeb(result.response.body);
        body.on('error', (error) => {
            if (!abort.signal.aborted) log.error(`Stream broke: ${error.message}`);
            res.end();
        });
        if (!conversation.search) return body.pipe(res);
        const filter = createAnswerFilter();
        body.on('data', (chunk) => res.write(filter.feed(chunk)));
        body.on('end', () => res.end(filter.end()));
    });

    app.options('/api/transcribe', corsCheck);
    app.post('/api/transcribe', corsCheck, requireUser(voiceMinute), express.raw({ type: () => true, limit: '2mb' }), async (req, res) => {
        const contentType = req.headers['content-type'];
        if (!extensionFor(contentType) || !Buffer.isBuffer(req.body) || !req.body.length) {
            return res.status(400).json({ error: 'No recording', code: 'bad_audio' });
        }
        if (!env.GROQ_API_KEY) return res.status(500).json({ error: 'Server is missing GROQ_API_KEY' });

        const day = voiceDay(req.uid);
        if (!day.allowed) return tooMany(res, day.retryAfter, 'daily_limit');
        if (req.guest) {
            let allowance = guestVoicePerIp(req.ip || 'unknown');
            if (allowance.allowed) allowance = guestVoiceTotal('all');
            if (!allowance.allowed) return tooMany(res, allowance.retryAfter, 'guest_limit');
        }

        const result = await transcribe({ env, audio: req.body, contentType, fetchImpl, log });
        if (result.ok) return res.json({ text: result.text });
        if (result.status === 429) return tooMany(res, result.retryAfter, 'quota');
        return res.status(502).json({ error: 'Upstream AI error', code: 'upstream' });
    });

    // Same-origin API address when this server also hosts the website.
    app.get('/config.js', (req, res) => {
        res.type('application/javascript').setHeader('Cache-Control', 'no-cache');
        res.send("window.EBEX_API_BASE = '';\n");
    });

    for (const file of PUBLIC_FILES) {
        const routes = file === 'index.html' ? ['/', '/index.html'] : [`/${file}`];
        app.get(routes, (req, res) => res.sendFile(path.join(__dirname, file)));
    }

    app.use((err, req, res, next) => {
        if (/CORS/.test(err.message)) return res.status(403).json({ error: 'Origin not allowed' });
        if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Too large', code: 'bad_image' });
        if (err.status && err.status < 500) return res.status(err.status).json({ error: 'Bad request' });
        log.error(err);
        if (res.headersSent) return res.end();
        res.status(500).json({ error: 'Internal server error' });
    });

    return app;
}

module.exports = { createApp, loadEnv, PUBLIC_FILES };

if (require.main === module) {
    loadEnv(path.join(__dirname, '.env'));
    if (!process.env.GROQ_API_KEY) console.warn('GROQ_API_KEY is not set. Add it to .env');
    const port = process.env.PORT || 3001;
    createApp().listen(port, () => console.log(`EbexAI running on http://localhost:${port}`));
}
