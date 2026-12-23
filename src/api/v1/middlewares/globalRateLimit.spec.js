import assert from "node:assert/strict"
import test from "node:test"
import express from "express"
import { SignJWT } from "jose"

// supabase.js reads these at import time; set them before the dynamic import so the spec needs no .env
const SUPABASE_URL = "https://supabase.test"
const JWT_SECRET = "test-supabase-jwt-secret-at-least-32-bytes"
Object.assign(process.env, {
    SUPABASE_URL,
    SUPABASE_ANON_KEY: "anon",
    SUPABASE_SERVICE_ROLE_KEY: "service",
    SUPABASE_JWT_SECRET: JWT_SECRET,
    SUPABASE_JWKS_URL: `${SUPABASE_URL}/auth/v1/.well-known/jwks.json`,
})

const { INTERNAL_SECRET_HEADER, attachRateLimitKey } = await import("./rateLimitKey.js")
const {
    ANONYMOUS_REQUEST_LIMIT,
    AUTHENTICATED_REQUEST_LIMIT,
    DEVICE_REQUEST_LIMIT,
    createDeviceIdIssuer,
    createGlobalRateLimiter,
    isGlobalRateLimitEnabled,
} = await import("./globalRateLimit.js")
const { DEVICE_ID_HEADER, createDeviceToken, readDeviceId } = await import("#utils/auth/deviceId.js")

const SECRET = "b".repeat(64)

// Same middleware order as app.js; limits shrunk to 2 / 3 so a handful of requests reaches them. Memory store only.
const startApp = async (t, env, { newDeviceLimit = 2, anonymousLimit = 2, createStore } = {}) => {
    process.env.INTERNAL_API_SECRET = SECRET
    process.env.RATE_LIMIT_ID_SECRET = "d".repeat(64)
    const app = express()
    app.set("trust proxy", 1)
    app.use(attachRateLimitKey)
    app.use(createDeviceIdIssuer({ env, limit: newDeviceLimit, createStore }))
    app.use(createGlobalRateLimiter({ env, anonymousLimit, authenticatedLimit: 3, deviceLimit: 2 }))
    app.get("/ok", (req, res) => res.json({ ok: true }))
    const server = await new Promise(resolve => {
        const listening = app.listen(0, "127.0.0.1", () => resolve(listening))
    })
    t.after(() => {
        delete process.env.INTERNAL_API_SECRET
        delete process.env.RATE_LIMIT_ID_SECRET
        return new Promise(resolve => server.close(resolve))
    })
    const baseUrl = `http://127.0.0.1:${server.address().port}`
    return (headers = {}) => fetch(`${baseUrl}/ok`, { headers })
}

const statuses = async (get, count, headers) => {
    const result = []
    for (let i = 0; i < count; i++) result.push((await get(headers)).status)
    return result
}

const signToken = sub =>
    new SignJWT({})
        .setProtectedHeader({ alg: "HS256" })
        .setSubject(sub)
        .setIssuer(`${SUPABASE_URL}/auth/v1`)
        .setExpirationTime("5m")
        .sign(new TextEncoder().encode(JWT_SECRET))

test("the global limiter is only enabled by RATE_LIMIT_ENABLED=true, never by ENV", () => {
    assert.equal(isGlobalRateLimitEnabled({ RATE_LIMIT_ENABLED: "true" }), true)
    for (const env of [{}, { ENV: "production" }, { RATE_LIMIT_ENABLED: "1" }, { RATE_LIMIT_ENABLED: "TRUE" }]) {
        assert.equal(isGlobalRateLimitEnabled(env), false, JSON.stringify(env))
    }
})

test("disabled: no limit, no RateLimit headers, and no store is created", async t => {
    let storeCreated = false
    const limiter = createGlobalRateLimiter({ env: { ENV: "production" }, createStore: () => (storeCreated = true) })
    assert.equal(storeCreated, false)
    assert.equal(typeof limiter, "function")

    const get = await startApp(t, {})
    assert.deepEqual(await statuses(get, 4), [200, 200, 200, 200])
    assert.equal((await get()).headers.get("ratelimit"), null)
})

test("enabled: anonymous requests are limited per IP and get draft-7 headers", async t => {
    const get = await startApp(t, { RATE_LIMIT_ENABLED: "true" })
    const first = await get()
    assert.equal(first.status, 200)
    assert.match(first.headers.get("ratelimit") ?? "", /limit=2/)
    assert.deepEqual(await statuses(get, 2), [200, 429])
    assert.equal((await get()).status, 429)
})

test("enabled: requests with the internal secret are never limited", async t => {
    const get = await startApp(t, { RATE_LIMIT_ENABLED: "true" })
    const internal = { [INTERNAL_SECRET_HEADER]: SECRET }
    assert.deepEqual(await statuses(get, 6, internal), [200, 200, 200, 200, 200, 200])
    // skipped requests carry no RateLimit header, which is how the rollout check tells the secret was accepted
    assert.equal((await get(internal)).headers.get("ratelimit"), null)
    // and they do not spend the IP bucket that visitors from the same address share
    assert.deepEqual(await statuses(get, 3), [200, 200, 429])
})

test("enabled: a wrong internal secret is limited like any anonymous caller", async t => {
    const get = await startApp(t, { RATE_LIMIT_ENABLED: "true" })
    assert.deepEqual(await statuses(get, 3, { [INTERNAL_SECRET_HEADER]: "c".repeat(64) }), [200, 200, 429])
})

test("enabled: signed-in users get their own, larger bucket", async t => {
    const get = await startApp(t, { RATE_LIMIT_ENABLED: "true" })
    const auth = { authorization: `Bearer ${await signToken("user-1")}` }
    assert.deepEqual(await statuses(get, 4, auth), [200, 200, 200, 429])
    // the user's requests did not use up the anonymous IP bucket
    assert.deepEqual(await statuses(get, 3), [200, 200, 429])
})

test("the limits are 500 signed in, 250 per phone and 1,000 per IP", () => {
    assert.deepEqual([AUTHENTICATED_REQUEST_LIMIT, DEVICE_REQUEST_LIMIT, ANONYMOUS_REQUEST_LIMIT], [500, 250, 1000])
})

test("enabled: two phones on one IP do not spend each other's quota", async t => {
    const get = await startApp(t, { RATE_LIMIT_ENABLED: "true" })
    const heavy = { [DEVICE_ID_HEADER]: createDeviceToken() }
    const other = { [DEVICE_ID_HEADER]: createDeviceToken() }
    assert.deepEqual(await statuses(get, 3, heavy), [200, 200, 429])
    assert.deepEqual(await statuses(get, 2, other), [200, 200])
    // nor the shared IP quota of phones without an id
    assert.deepEqual(await statuses(get, 3), [200, 200, 429])
})

test("enabled: a new phone on a used-up IP is refused once and works with the id from that answer", async t => {
    const get = await startApp(t, { RATE_LIMIT_ENABLED: "true" })
    await statuses(get, 2)

    const refused = await get({ "x-imotko-client": "mobile" })
    assert.equal(refused.status, 429)

    const id = refused.headers.get(DEVICE_ID_HEADER)
    assert.ok(id)
    assert.equal((await get({ "x-imotko-client": "mobile", [DEVICE_ID_HEADER]: id })).status, 200)
})

const ENABLED = { RATE_LIMIT_ENABLED: "true" }
const MOBILE = { "x-imotko-client": "mobile" }
const issuedId = async (get, headers) => (await get(headers)).headers.get(DEVICE_ID_HEADER)

test("only our app gets a phone id, and only while it has no valid one", async t => {
    const get = await startApp(t, ENABLED, { newDeviceLimit: 10, anonymousLimit: 10 })

    const token = await issuedId(get, MOBILE)
    assert.ok(readDeviceId(token))
    assert.ok(readDeviceId(await issuedId(get, { ...MOBILE, [DEVICE_ID_HEADER]: "old.wrong" })))
    assert.equal(await issuedId(get, { ...MOBILE, [DEVICE_ID_HEADER]: token }), null)
    assert.equal(await issuedId(get, {}), null)
    assert.equal(await issuedId(get, { "x-imotko-client": "web" }), null)

    delete process.env.RATE_LIMIT_ID_SECRET
    assert.equal(await issuedId(get, MOBILE), null, "secret unset")
})

test("past the cap an IP gets no more new ids, but its requests still go through", async t => {
    const get = await startApp(t, ENABLED, { anonymousLimit: 10 })
    assert.ok(await issuedId(get, MOBILE))
    assert.ok(await issuedId(get, MOBILE))

    const capped = await get(MOBILE)
    assert.equal(capped.status, 200)
    assert.equal(capped.headers.get(DEVICE_ID_HEADER), null)
    // the RateLimit header describes the request quota, not the cap on new ids
    assert.match(capped.headers.get("ratelimit"), /limit=10, remaining=7/)
})

test("a script that drops its id for a new one ends up refused", async t => {
    const get = await startApp(t, ENABLED)
    const ids = [await issuedId(get, MOBILE), await issuedId(get, MOBILE)]
    for (const id of ids) await statuses(get, 2, { ...MOBILE, [DEVICE_ID_HEADER]: id })

    const refused = await get(MOBILE)
    assert.equal(refused.status, 429)
    assert.equal(refused.headers.get(DEVICE_ID_HEADER), null)
})

test("the cap is per IP, and phones that already have an id do not use it up", async t => {
    const get = await startApp(t, ENABLED, { anonymousLimit: 10 })
    const known = { ...MOBILE, [DEVICE_ID_HEADER]: createDeviceToken() }
    await statuses(get, 3, known)
    assert.ok(await issuedId(get, MOBILE))
    assert.ok(await issuedId(get, MOBILE))
    assert.equal(await issuedId(get, MOBILE), null)
    assert.ok(await issuedId(get, { ...MOBILE, "x-forwarded-for": "203.0.113.9" }))
})

test("when the store fails, new phones still get an id", async t => {
    const down = async () => {
        throw new Error("Redis is down")
    }
    const createStore = () => ({ increment: down, decrement: down, resetKey: down })
    t.mock.method(console, "error", () => {})
    const get = await startApp(t, ENABLED, { createStore })
    const response = await get(MOBILE)
    assert.equal(response.status, 200)
    assert.ok(response.headers.get(DEVICE_ID_HEADER))
})

test("disabled: no phone ids and no store", async t => {
    let storeCreated = false
    const get = await startApp(t, {}, { createStore: () => (storeCreated = true) })
    const response = await get(MOBILE)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get(DEVICE_ID_HEADER), null)
    assert.equal(storeCreated, false)
})
