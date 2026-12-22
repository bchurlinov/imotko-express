/**
 * Server-level settings that depend on the host (our own VPS: Dokploy, with Traefik in front of the app)
 * @module config/server
 */

/**
 * One proxy (Traefik) sits in front of the app on our VPS.
 *
 * SECURITY: this was 2, for Railway, which we no longer use. On the VPS a 2 makes Express believe an address the caller
 * writes into X-Forwarded-For, so anyone could fake their IP and avoid the rate limits. The VPS sets TRUST_PROXY_HOPS=1
 * itself; the default now matches, so a missing variable is safe too.
 */
export const DEFAULT_TRUST_PROXY_HOPS = 1

/**
 * Number of proxy hops Express trusts when resolving req.ip from X-Forwarded-For.
 * Traefik -> app is 1. Set TRUST_PROXY_HOPS=2 only if another proxy (e.g. Cloudflare) is put in front of Traefik.
 * An unset or invalid value keeps the default.
 * @param {NodeJS.ProcessEnv} [env] - Environment to read from
 * @returns {number} Hop count for app.set("trust proxy", ...)
 */
export function resolveTrustProxyHops(env = process.env) {
    const raw = env.TRUST_PROXY_HOPS?.trim()
    if (!raw || !/^\d+$/.test(raw)) return DEFAULT_TRUST_PROXY_HOPS
    return Number(raw)
}

/**
 * The IP debug route echoes req.ip / X-Forwarded-For so a new host's proxy setup can be verified.
 * Off unless DEBUG_IP_ROUTE is exactly "true"; remove the flag once the check is done.
 * @param {NodeJS.ProcessEnv} [env] - Environment to read from
 * @returns {boolean} True when the route should be mounted
 */
export const isDebugIpRouteEnabled = (env = process.env) => env.DEBUG_IP_ROUTE === "true"
