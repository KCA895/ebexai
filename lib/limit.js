// Small in-memory fixed-window limiter. Resets when the server restarts.
function createLimiter({ windowMs, max }) {
    const hits = new Map();

    setInterval(() => {
        const now = Date.now();
        for (const [key, record] of hits) if (now > record.resetAt) hits.delete(key);
    }, 5 * 60 * 1000).unref();

    return function take(key) {
        const now = Date.now();
        let record = hits.get(key);
        if (!record || now > record.resetAt) {
            record = { count: 0, resetAt: now + windowMs };
            hits.set(key, record);
        }
        record.count += 1;
        return {
            allowed: record.count <= max,
            retryAfter: Math.ceil((record.resetAt - now) / 1000)
        };
    };
}

module.exports = { createLimiter };
