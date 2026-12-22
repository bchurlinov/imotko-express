/**
 * Get the IP address from an Express request.
 *
 * SECURITY: uses request.ip, which Express works out from the proxies we trust (TRUST_PROXY_HOPS, the same value the
 * global rate limiter relies on). It used to take the first X-Forwarded-For entry, but the caller writes that one: a
 * made-up address per request avoided the guest account limits and faked the addresses stored with views and favorites.
 * @param {import('express').Request} request - The Express request object
 * @returns {string} The IP address or "Unknown" if not found
 */
export const getIpAddress = request => request.ip || request.socket?.remoteAddress || "Unknown"
