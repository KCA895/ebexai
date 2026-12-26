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
        return payload.sub;
    };
}

module.exports = { createVerifier };
