// Device, IP and location data is recorded for the site owner's own account only,
// so visitors are not tracked and need no consent banner.
const OWNER_EMAIL = 'kelvinchristianangelo@gmail.com';

// Verified only: otherwise anyone could register the address and be recorded.
export function isOwner(user) {
    return user?.email === OWNER_EMAIL && user.emailVerified === true;
}
