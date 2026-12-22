import { createHash, timingSafeEqual } from "node:crypto"

const BEARER_PREFIX = "Bearer "

// A short token could be guessed. `openssl rand -hex 32` gives 64 characters.
const MIN_TOKEN_LENGTH = 32

const isUsableToken = token => typeof token === "string" && token.length >= MIN_TOKEN_LENGTH

const sha256 = value => createHash("sha256").update(value).digest()

/**
 * Compares a caller's token with the server's in constant time.
 * @param {string | undefined} provided - Token sent by the caller
 * @param {string | undefined} expected - MCP_READ_TOKEN
 * @returns {boolean} False for every caller while the server's token is unset or too short
 */
export const isValidMcpToken = (provided, expected) => {
    if (!isUsableToken(expected) || typeof provided !== "string") return false
    // Hashing first gives both sides the same length, which timingSafeEqual requires.
    return timingSafeEqual(sha256(provided), sha256(expected))
}

/**
 * Protects /mcp with MCP_READ_TOKEN. The endpoint is off (404) until a token of at least 32 characters is set.
 * This token is not a Supabase login, so it opens no other route.
 * @param {{ env?: NodeJS.ProcessEnv }} [options] - Environment to read from
 * @returns {import('express').RequestHandler} Middleware
 */
export const createMcpTokenGuard =
    ({ env = process.env } = {}) =>
    (req, res, next) => {
        const expected = env.MCP_READ_TOKEN
        if (!isUsableToken(expected)) return res.status(404).json({ data: null, code: 404, message: "notFound" })

        const header = req.headers.authorization
        const provided = header?.startsWith(BEARER_PREFIX) ? header.slice(BEARER_PREFIX.length).trim() : undefined
        if (!isValidMcpToken(provided, expected)) {
            return res.status(401).json({ data: null, code: 401, message: "unauthorized" })
        }

        return next()
    }
