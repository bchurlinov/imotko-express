import { createHmac, randomUUID, timingSafeEqual } from "node:crypto"

/**
 * SECURITY(LIMIT-01): signed-out phones used to be counted per IP only. Mobile carriers put many phones behind one IP,
 * so one heavy user or script could spend everyone's quota. Each phone now gets a random ID from us and is counted on
 * its own. The ID is signed: without the signature a script could invent a new ID, and a new quota, for every request.
 */
export const DEVICE_ID_HEADER = "x-imotko-device-id"

const MIN_SECRET_LENGTH = 32

/**
 * @param {NodeJS.ProcessEnv} env - Environment to read from
 * @returns {string | null} The signing secret, or null when it is unset or too short
 */
const getSecret = env => {
    const secret = env.RATE_LIMIT_ID_SECRET
    return typeof secret === "string" && secret.length >= MIN_SECRET_LENGTH ? secret : null
}

const sign = (id, secret) => createHmac("sha256", secret).update(`device-id:${id}`).digest("base64url")

/**
 * @param {NodeJS.ProcessEnv} [env] - Environment to read from
 * @returns {string | null} A new `<uuid>.<signature>` token, or null without a secret
 */
export const createDeviceToken = (env = process.env) => {
    const secret = getSecret(env)
    if (!secret) return null
    const id = randomUUID()
    return `${id}.${sign(id, secret)}`
}

/**
 * @param {unknown} token - Header value sent by the app
 * @param {NodeJS.ProcessEnv} [env] - Environment to read from
 * @returns {string | null} The ID, or null when the token was not signed by us
 */
export const readDeviceId = (token, env = process.env) => {
    const secret = getSecret(env)
    if (!secret || typeof token !== "string") return null

    const [id, signature, ...rest] = token.split(".")
    if (!id || !signature || rest.length) return null

    const provided = Buffer.from(signature)
    const expected = Buffer.from(sign(id, secret))
    return provided.length === expected.length && timingSafeEqual(provided, expected) ? id : null
}
