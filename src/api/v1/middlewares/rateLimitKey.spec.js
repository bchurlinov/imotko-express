import assert from "node:assert/strict"
import test from "node:test"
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

const {
    INTERNAL_SECRET_HEADER,
    attachRateLimitKey,
    isTrustedInternalCaller,
    normalizeIp,
    resolveInternalCallerStatus,
    resolveRateLimitKey,
} = await import("./rateLimitKey.js")
const { DEVICE_ID_HEADER, createDeviceToken, readDeviceId } = await import("#utils/auth/deviceId.js")

const SECRET = "a".repeat(64)
const ENV = { INTERNAL_API_SECRET: SECRET }

const fakeReq = ({ headers = {}, ip = "203.0.113.7" } = {}) => ({ headers, ip })
const fakeRes = () => {
    const headers = {}
    return { headers, setHeader: (name, value) => (headers[name.toLowerCase()] = value) }
}

const DEVICE_SECRET = "d".repeat(64)
const withDeviceSecret = t => {
    process.env.RATE_LIMIT_ID_SECRET = DEVICE_SECRET
    t.after(() => delete process.env.RATE_LIMIT_ID_SECRET)
}

const signToken = (sub, secret = JWT_SECRET) =>
    new SignJWT({})
        .setProtectedHeader({ alg: "HS256" })
        .setSubject(sub)
        .setIssuer(`${SUPABASE_URL}/auth/v1`)
        .setExpirationTime("5m")
        .sign(new TextEncoder().encode(secret))

test("the internal secret header is trusted only when it matches INTERNAL_API_SECRET", () => {
    assert.equal(isTrustedInternalCaller(fakeReq({ headers: { [INTERNAL_SECRET_HEADER]: SECRET } }), ENV), true)
})

test("missing, wrong, shorter or repeated internal secret headers are not trusted", () => {
    for (const value of [undefined, "", "wrong", SECRET.slice(1), `${SECRET}x`, [SECRET, SECRET]]) {
        const headers = value === undefined ? {} : { [INTERNAL_SECRET_HEADER]: value }
        assert.equal(isTrustedInternalCaller(fakeReq({ headers }), ENV), false, String(value))
    }
})

test("nobody is trusted while INTERNAL_API_SECRET is unset, even with an empty header", () => {
    for (const env of [{}, { INTERNAL_API_SECRET: "" }]) {
        assert.equal(isTrustedInternalCaller(fakeReq({ headers: { [INTERNAL_SECRET_HEADER]: "" } }), env), false)
        assert.equal(isTrustedInternalCaller(fakeReq({ headers: { [INTERNAL_SECRET_HEADER]: SECRET } }), env), false)
    }
})

test("internal caller status separates a missing header from a wrong one", () => {
    const status = (value, env = ENV) =>
        resolveInternalCallerStatus(
            fakeReq({ headers: value === undefined ? {} : { [INTERNAL_SECRET_HEADER]: value } }),
            env
        )

    assert.equal(status(SECRET), "yes")
    assert.equal(status(undefined), "no")
    assert.equal(status(""), "no")
    for (const value of ["wrong", SECRET.slice(1), `${SECRET}x`, [SECRET, SECRET]]) {
        assert.equal(status(value), "invalid", String(value))
    }
})

test("a header sent while INTERNAL_API_SECRET is unset is invalid, not trusted", () => {
    for (const env of [{}, { INTERNAL_API_SECRET: "" }]) {
        const req = fakeReq({ headers: { [INTERNAL_SECRET_HEADER]: SECRET } })
        assert.equal(resolveInternalCallerStatus(req, env), "invalid")
        assert.equal(resolveInternalCallerStatus(fakeReq(), env), "no")
    }
})

test("anonymous requests are keyed by IP, with IPv6 collapsed to its /64", async () => {
    assert.deepEqual(await resolveRateLimitKey(fakeReq()), { key: "ip:203.0.113.7", kind: "ip" })
    assert.deepEqual(await resolveRateLimitKey(fakeReq({ ip: "::ffff:198.51.100.4" })), {
        key: "ip:198.51.100.4",
        kind: "ip",
    })
    assert.equal(normalizeIp("2001:db8:1:2:3:4:5:6"), "2001:db8:1:2::/64")
    assert.equal(normalizeIp("2001:db8::1"), "2001:db8:0:0::/64")
})

test("a verified Supabase token keys the request by user id", async () => {
    const token = await signToken("user-123")
    const key = await resolveRateLimitKey(fakeReq({ headers: { authorization: `Bearer ${token}` } }))
    assert.deepEqual(key, { key: "user:user-123", kind: "user" })
})

test("a token signed with another secret falls back to the IP bucket", async () => {
    const token = await signToken("forged-user", "some-other-secret-that-is-long-enough")
    const key = await resolveRateLimitKey(fakeReq({ headers: { authorization: `Bearer ${token}` } }))
    assert.deepEqual(key, { key: "ip:203.0.113.7", kind: "ip" })
})

test("attachRateLimitKey sets the bucket and the internal flag, then calls next", async t => {
    t.after(() => delete process.env.INTERNAL_API_SECRET)
    process.env.INTERNAL_API_SECRET = SECRET

    const internal = fakeReq({ headers: { [INTERNAL_SECRET_HEADER]: SECRET } })
    const visitor = fakeReq({ headers: { [INTERNAL_SECRET_HEADER]: "guess" } })
    const anonymous = fakeReq()
    let calls = 0
    const next = () => calls++

    await attachRateLimitKey(internal, fakeRes(), next)
    await attachRateLimitKey(visitor, fakeRes(), next)
    await attachRateLimitKey(anonymous, fakeRes(), next)

    assert.equal(calls, 3)
    assert.equal(internal.trustedInternalCaller, true)
    assert.equal(internal.internalCallerStatus, "yes")
    assert.equal(visitor.trustedInternalCaller, false)
    assert.equal(visitor.internalCallerStatus, "invalid")
    assert.equal(anonymous.trustedInternalCaller, false)
    assert.equal(anonymous.internalCallerStatus, "no")
    assert.deepEqual(visitor.rateLimitKey, { key: "ip:203.0.113.7", kind: "ip" })
})

test("a phone with a valid id gets its own bucket, whatever its IP", async t => {
    withDeviceSecret(t)
    const token = createDeviceToken()
    const key = await resolveRateLimitKey(fakeReq({ headers: { [DEVICE_ID_HEADER]: token } }))
    assert.deepEqual(key, { key: `device:${readDeviceId(token)}`, kind: "device" })
})

test("a signed-in user is counted as the user, not as the phone", async t => {
    withDeviceSecret(t)
    const headers = { [DEVICE_ID_HEADER]: createDeviceToken(), authorization: `Bearer ${await signToken("user-123")}` }
    assert.deepEqual(await resolveRateLimitKey(fakeReq({ headers })), { key: "user:user-123", kind: "user" })
})

test("a made-up phone id falls back to the IP bucket", async t => {
    withDeviceSecret(t)
    const headers = { [DEVICE_ID_HEADER]: "0b0e7a52-93a4-4c39-8f5e-0f6f3f0f8a11.guess" }
    assert.deepEqual(await resolveRateLimitKey(fakeReq({ headers })), { key: "ip:203.0.113.7", kind: "ip" })
})

test("only our app gets a phone id, and only while it has no valid one", async t => {
    const issued = async headers => {
        const res = fakeRes()
        await attachRateLimitKey(fakeReq({ headers }), res, () => {})
        return res.headers[DEVICE_ID_HEADER]
    }

    assert.equal(await issued({ "x-imotko-client": "mobile" }), undefined, "secret unset")

    withDeviceSecret(t)
    const token = await issued({ "x-imotko-client": "mobile" })
    assert.ok(readDeviceId(token))
    assert.ok(readDeviceId(await issued({ "x-imotko-client": "mobile", [DEVICE_ID_HEADER]: "old.wrong" })))
    assert.equal(await issued({ "x-imotko-client": "mobile", [DEVICE_ID_HEADER]: token }), undefined)
    assert.equal(await issued({}), undefined)
    assert.equal(await issued({ "x-imotko-client": "web" }), undefined)
})
