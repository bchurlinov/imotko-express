import rateLimit from "express-rate-limit"
import { sharedRateLimitOptions } from "#config/rateLimit.config.js"
import { DEVICE_ID_HEADER, createDeviceToken, readDeviceId } from "#utils/auth/deviceId.js"
import { normalizeIp } from "./rateLimitKey.js"

// Authenticated requests are bucketed per Supabase user id, so mobile clients
// sharing a carrier NAT address do not exhaust each other's budget. Anonymous
// traffic still falls back to a (IPv6 /64 normalized) IP bucket.
// SECURITY(LIMIT-01): signed-out phones with our signed ID get 250 each. The IP bucket went from 250 to 1,000, because
// it is now shared by app versions that do not send an ID yet; with 250, one heavy user blocked the others on that IP.
export const AUTHENTICATED_REQUEST_LIMIT = 500
export const DEVICE_REQUEST_LIMIT = 250
export const ANONYMOUS_REQUEST_LIMIT = 1000
// A phone's first start can send several requests before the first answer brings its ID, and each of them gets one. So
// this is room for roughly ten new phones on one carrier IP, not for sixty.
export const NEW_DEVICE_ID_LIMIT = 60
const WINDOW_MS = 15 * 60 * 1000
const CAP_REACHED = Symbol("new device ID cap reached")

/**
 * The global limiter is off unless RATE_LIMIT_ENABLED is exactly "true".
 * Deliberately not tied to ENV: ENV was never set in production, and the switch must be an explicit decision
 * made only after imotko and imotko-templates send INTERNAL_API_SECRET.
 * @param {NodeJS.ProcessEnv} [env] - Environment to read from
 * @returns {boolean} True when the global limiter should run
 */
export const isGlobalRateLimitEnabled = (env = process.env) => env.RATE_LIMIT_ENABLED === "true"

/**
 * Global limiter for every API route. Runs after attachRateLimitKey, which resolves `req.rateLimitKey`
 * and `req.trustedInternalCaller`; our own servers (web, templates) are skipped.
 *
 * @param {object} [options]
 * @param {NodeJS.ProcessEnv} [options.env] - Environment to read from
 * @param {() => import('express-rate-limit').Store | undefined} [options.createStore] - Called only when enabled,
 *   so a disabled limiter never opens a Redis store. Undefined keeps the in-memory store.
 * @param {number} [options.anonymousLimit] - Requests per window for an IP bucket
 * @param {number} [options.authenticatedLimit] - Requests per window for a user bucket
 * @param {number} [options.deviceLimit] - Requests per window for a phone bucket
 * @returns {import('express').RequestHandler} Limiter, or a pass-through when disabled
 */
export const createGlobalRateLimiter = ({
    env = process.env,
    createStore = () => undefined,
    anonymousLimit = ANONYMOUS_REQUEST_LIMIT,
    authenticatedLimit = AUTHENTICATED_REQUEST_LIMIT,
    deviceLimit = DEVICE_REQUEST_LIMIT,
} = {}) => {
    if (!isGlobalRateLimitEnabled(env)) return (req, res, next) => next()

    const limits = { user: authenticatedLimit, device: deviceLimit }

    return rateLimit({
        ...sharedRateLimitOptions,
        windowMs: WINDOW_MS,
        limit: req => limits[req.rateLimitKey?.kind] ?? anonymousLimit,
        keyGenerator: req => req.rateLimitKey?.key ?? `ip:${req.ip}`,
        skip: req => req.trustedInternalCaller === true,
        store: createStore(),
        standardHeaders: "draft-7",
        legacyHeaders: false,
        message: {
            data: null,
            code: 429,
            message: "rateLimited",
        },
    })
}

/**
 * Gives our app its signed ID, at most NEW_DEVICE_ID_LIMIT per IP and window. Runs before the global limiter, so a 429
 * answer carries the ID too: a new phone on a used-up IP is refused once, and its next request has its own quota.
 *
 * SECURITY(LIMIT-01): every new ID is a new quota. Without the cap a script could drop its ID and ask for another one
 * whenever its quota was used up, so the limits above did not hold it back. Past the cap requests still go through, but
 * without an ID they share the IP quota.
 *
 * @param {object} [options]
 * @param {NodeJS.ProcessEnv} [options.env] - Environment to read from
 * @param {() => import('express-rate-limit').Store | undefined} [options.createStore] - Called only when enabled; must
 *   use another prefix than the global limiter
 * @param {number} [options.limit] - New IDs per window for one IP
 * @returns {import('express').RequestHandler} ID issuer, or a pass-through when the global limiter is disabled
 */
export const createDeviceIdIssuer = ({
    env = process.env,
    createStore = () => undefined,
    limit = NEW_DEVICE_ID_LIMIT,
} = {}) => {
    if (!isGlobalRateLimitEnabled(env)) return (req, res, next) => next()

    const countNewId = rateLimit({
        ...sharedRateLimitOptions,
        windowMs: WINDOW_MS,
        limit,
        keyGenerator: req => normalizeIp(req.ip),
        store: createStore(),
        standardHeaders: false,
        legacyHeaders: false,
        handler: (req, res, next) => next(CAP_REACHED),
    })

    return (req, res, next) => {
        const needsId = req.headers["x-imotko-client"] === "mobile" && !readDeviceId(req.headers[DEVICE_ID_HEADER])
        const token = needsId ? createDeviceToken() : null
        if (!token) return next()

        return countNewId(req, res, reason => {
            // Any other reason is a counting error. It never fails the request, and the phone still gets its ID.
            if (reason !== CAP_REACHED) res.setHeader(DEVICE_ID_HEADER, token)
            next()
        })
    }
}
