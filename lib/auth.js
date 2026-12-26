// Verifies Firebase ID tokens so only signed-in users can spend AI quota.
// Needs no service account: tokens are checked against Google's public keys.
const { createRemoteJWKSet, jwtVerify } = require('jose');

const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

function createVerifier(projectId, keys = createRemoteJWKSet(new URL(JWKS_URL))) {
    return async function verify(token) {
        const { payload } = await jwtVerify(token, keys, {
            algorithms: ['RS256'],
            issuer: `https://securetoken.google.com/${projectId}`,
            audience: projectId,
            requiredClaims: ['exp', 'sub']
        });
        if (typeof payload.sub !== 'string' || !payload.sub) throw new Error('Token has no subject');
        // Anyone can make endless guest accounts, so the server limits them harder
        const { sign_in_provider: provider, identities } = payload.firebase || {};
        return { uid: payload.sub, guest: provider === 'anonymous' && !Object.keys(identities || {}).length };
    };
}

module.exports = { createVerifier };
