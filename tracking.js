// Device and location data for the admin dashboard.
// Only called after the user has explicitly agreed (see the consent dialog).
import { doc, setDoc, serverTimestamp } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js';

export async function collectUserData(db, user, sessionId) {
    const deviceInfo = {
        userAgent: navigator.userAgent,
        platform: navigator.platform,
        language: navigator.language,
        languages: navigator.languages,
        cookieEnabled: navigator.cookieEnabled,
        onLine: navigator.onLine,
        hardwareConcurrency: navigator.hardwareConcurrency,
        deviceMemory: navigator.deviceMemory || 'unknown',
        screenResolution: `${window.screen.width}x${window.screen.height}`,
        screenColorDepth: window.screen.colorDepth,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        timezoneOffset: new Date().getTimezoneOffset(),
        touchSupport: navigator.maxTouchPoints || 0,
        hasTouchscreen: 'ontouchstart' in window
    };

    const [locationData, webrtc, battery] = await Promise.all([
        getLocationAndVPNData(), getWebRTCIPs(), getBatteryInfo()
    ]);
    const timezoneAnalysis = computeTimezoneAnalysis(locationData, deviceInfo);

    const addRisk = (points) => {
        locationData.vpnLikely = true;
        if (locationData.vpnDetection) {
            locationData.vpnDetection.riskScore = Math.min(100, (locationData.vpnDetection.riskScore || 0) + points);
        }
    };
    if (timezoneAnalysis.mismatch) {
        locationData.timezoneMismatch = true;
        addRisk(25);
    }
    if (locationData.ip && locationData.ip !== 'unknown' && webrtc.publicIPs.some((ip) => ip !== locationData.ip)) {
        locationData.webrtcIpMismatch = true;
        addRisk(30);
    }

    let authMethod = 'anonymous';
    if (user.email) authMethod = user.providerData[0]?.providerId === 'google.com' ? 'google' : 'email';

    await setDoc(doc(db, 'users', user.uid), {
        email: user.email || 'anonymous',
        lastSeen: serverTimestamp()
    }, { merge: true });

    await setDoc(doc(db, 'users', user.uid, 'sessions', sessionId), {
        userId: user.uid,
        sessionId,
        authMethod,
        email: user.email || 'anonymous',
        timestamp: serverTimestamp(),
        consent: true,
        deviceInfo,
        browserInfo: getBrowserInfo(),
        location: locationData,
        network: getNetworkInfo(),
        battery,
        performance: getPerformanceMetrics(),
        fingerprint: { canvas: getCanvasFingerprint(), webgl: getWebGLInfo() },
        deviceTracking: getDeviceTracking(),
        webrtc,
        timezoneAnalysis
    });
}

function getBrowserInfo() {
    const ua = navigator.userAgent;
    // Order matters: Edge also says "Chrome", and Chrome also says "Safari".
    const browsers = [
        ['Edge', /Edg(?:e|A|iOS)?\/(\d+\.\d+)/],
        ['Firefox', /(?:Firefox|FxiOS)\/(\d+\.\d+)/],
        ['Chrome', /(?:Chrome|CriOS)\/(\d+\.\d+)/],
        ['Safari', /Version\/(\d+\.\d+).*Safari/]
    ];
    const found = browsers.find(([, pattern]) => pattern.test(ua));
    let os = 'Unknown';
    if (/Android/.test(ua)) os = 'Android';
    else if (/iPhone|iPad|iPod/.test(ua)) os = 'iOS';
    else if (/Windows/.test(ua)) os = 'Windows';
    else if (/Mac/.test(ua)) os = 'MacOS';
    else if (/Linux/.test(ua)) os = 'Linux';

    return {
        name: found ? found[0] : 'Unknown',
        version: found ? ua.match(found[1])[1] : 'Unknown',
        os,
        isMobile: /Mobile|Android|iPhone|iPad/i.test(ua)
    };
}

async function getLocationAndVPNData() {
    try {
        const response = await fetch('https://ipapi.co/json/');
        if (!response.ok) throw new Error('lookup failed');
        const raw = await response.json();
        const data = {
            ip: raw.ip,
            country: raw.country_name,
            countryCode: raw.country_code,
            region: raw.region,
            city: raw.city,
            zipCode: raw.postal,
            latitude: raw.latitude,
            longitude: raw.longitude,
            timezone: raw.timezone,
            isp: raw.org,
            organization: raw.org,
            asn: raw.asn
        };
        const suspicious = isSuspiciousISP(data.isp || '');
        return {
            ...data,
            vpnDetection: { isProxy: false, isHosting: false, suspiciousISP: suspicious, riskScore: suspicious ? 20 : 0 },
            vpnLikely: suspicious,
            vpnProvider: identifyVPNProvider(data.isp || ''),
            source: 'ipapi.co'
        };
    } catch (error) {
        return { ip: 'unknown', country: 'unknown', city: 'unknown', isp: 'unknown', vpnLikely: false, source: 'none' };
    }
}

function isSuspiciousISP(isp) {
    return /vpn|proxy|datacenter|hosting|cloud|server|digital ?ocean|amazon|\baws\b|azure|linode|vultr|\bovh\b/i.test(isp);
}

function identifyVPNProvider(isp) {
    const providers = ['NordVPN', 'ExpressVPN', 'Surfshark', 'ProtonVPN', 'Mullvad', 'CyberGhost',
        'TunnelBear', 'Windscribe', 'IPVanish', 'PureVPN', 'Hotspot Shield', 'Private Internet Access'];
    const text = isp.toLowerCase().replace(/\s/g, '');
    return providers.find((p) => text.includes(p.toLowerCase().replace(/\s/g, ''))) || 'Unknown/Custom VPN';
}

function getCanvasFingerprint() {
    try {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        canvas.width = 200;
        canvas.height = 50;
        ctx.textBaseline = 'top';
        ctx.font = '14px Arial';
        ctx.fillStyle = '#f60';
        ctx.fillRect(125, 1, 62, 20);
        ctx.fillStyle = '#069';
        ctx.fillText('EbexAI 🤖', 2, 15);
        ctx.fillStyle = 'rgba(102, 204, 0, 0.7)';
        ctx.fillText('Canvas FP', 4, 17);
        // The end of the data URL differs per device; the start is always the PNG header.
        return canvas.toDataURL().slice(-100);
    } catch (error) {
        return 'unavailable';
    }
}

function getWebGLInfo() {
    try {
        const gl = document.createElement('canvas').getContext('webgl');
        if (!gl) return 'unavailable';
        return {
            vendor: gl.getParameter(gl.VENDOR),
            renderer: gl.getParameter(gl.RENDERER),
            version: gl.getParameter(gl.VERSION)
        };
    } catch (error) {
        return 'unavailable';
    }
}

function getNetworkInfo() {
    const c = navigator.connection;
    return {
        type: c?.type || 'unknown',
        effectiveType: c?.effectiveType || 'unknown',
        downlink: c?.downlink || 'unknown',
        rtt: c?.rtt || 'unknown',
        saveData: c?.saveData || false
    };
}

async function getBatteryInfo() {
    try {
        if (!navigator.getBattery) return { level: 'unknown', charging: 'unknown' };
        const battery = await navigator.getBattery();
        return { level: Math.round(battery.level * 100) + '%', charging: battery.charging };
    } catch (error) {
        return { level: 'unknown', charging: 'unknown' };
    }
}

function getPerformanceMetrics() {
    const navigation = performance.getEntriesByType('navigation')[0];
    return {
        pageLoadTime: navigation ? Math.round(navigation.loadEventEnd) + 'ms' : 'unknown',
        domReadyTime: navigation ? Math.round(navigation.domContentLoadedEventEnd) + 'ms' : 'unknown'
    };
}

function getDeviceTracking() {
    try {
        let deviceId = localStorage.getItem('ebex_device_id');
        const isReturning = !!deviceId;
        if (!deviceId) {
            deviceId = crypto.randomUUID ? crypto.randomUUID() : 'dev-' + Date.now().toString(36);
            localStorage.setItem('ebex_device_id', deviceId);
        }
        const firstSeen = localStorage.getItem('ebex_first_seen') || new Date().toISOString();
        const visitCount = (parseInt(localStorage.getItem('ebex_visit_count'), 10) || 0) + 1;
        localStorage.setItem('ebex_first_seen', firstSeen);
        localStorage.setItem('ebex_visit_count', String(visitCount));
        return { deviceId, firstSeen, visitCount, isReturning };
    } catch (error) {
        return { deviceId: 'unavailable', firstSeen: 'unknown', visitCount: 0, isReturning: false };
    }
}

const isPrivateIP = (ip) => ip.endsWith('.local') ||
    /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|::1|fe80:|fc|fd)/i.test(ip);

// Asks a STUN server which addresses the browser exposes. Gives up after 2 seconds.
function getWebRTCIPs() {
    const result = { supported: false, ips: [], localIPs: [], publicIPs: [], detected: false };
    if (!window.RTCPeerConnection) return Promise.resolve(result);
    result.supported = true;

    return new Promise((resolve) => {
        const found = new Set();
        let pc;
        const done = () => {
            try { pc?.close(); } catch (error) { /* already closed */ }
            result.ips = [...found];
            result.localIPs = result.ips.filter(isPrivateIP);
            result.publicIPs = result.ips.filter((ip) => !isPrivateIP(ip));
            result.detected = result.ips.length > 0;
            resolve(result);
        };
        try {
            pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
            pc.onicecandidate = (event) => {
                if (!event.candidate) return done();
                const ip = event.candidate.candidate.split(' ')[4];
                if (ip && /[.:]/.test(ip)) found.add(ip);
            };
            pc.createDataChannel('ebex');
            pc.createOffer().then((offer) => pc.setLocalDescription(offer)).catch(done);
            setTimeout(done, 2000);
        } catch (error) {
            done();
        }
    });
}

function computeTimezoneAnalysis(locationData, deviceInfo) {
    const browserTimezone = deviceInfo.timezone || 'unknown';
    const ipTimezone = locationData.timezone || 'unknown';
    const checked = browserTimezone !== 'unknown' && ipTimezone !== 'unknown';
    return { browserTimezone, ipTimezone, mismatch: checked && browserTimezone !== ipTimezone, checked };
}
