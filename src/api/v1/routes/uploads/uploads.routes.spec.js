import assert from "node:assert/strict"
import http from "node:http"
import { after, afterEach, before, test } from "node:test"
import express from "express"

// Dummy values, set before the imports so dotenv cannot load real ones. Nothing here reaches Supabase or the database.
Object.assign(process.env, {
    SUPABASE_URL: "http://127.0.0.1:9",
    SUPABASE_ANON_KEY: "test-anon-key",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
    SUPABASE_JWKS_URL: "http://127.0.0.1:9/jwks",
    DATABASE_URL: "postgresql://test:test@127.0.0.1:9/test",
    DIRECT_URL: "postgresql://test:test@127.0.0.1:9/test",
})

const { default: prisma } = await import("#database/client.js")
const { supabaseAdmin } = await import("#utils/supabaseClient.js")
const { default: uploadsRouter } = await import("./uploads.routes.js")

// SECURITY(R2-12): the handlers refuse by throwing, and Express 4 does not catch what an async handler throws. Without a
// wrapper the caller gets no answer and app.js shuts the whole API down on the unhandled rejection.
const originals = {
    transaction: prisma.$transaction,
    clientFindUnique: prisma.client.findUnique,
    clientFindFirst: prisma.client.findFirst,
    memberFindUnique: prisma.agencyMember.findUnique,
    memberFindFirst: prisma.agencyMember.findFirst,
}
const authUser = { id: "auth-1", email: "seller@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" }
const signInAs = ({ role, member = null }) => {
    const user = { id: "u1", role, supabaseUserId: authUser.id, emailVerified: new Date() }
    const table = {
        findUnique: async () => user,
        findFirst: async () => null,
        findMany: async () => [],
        updateMany: async () => ({ count: 0 }),
    }
    prisma.$transaction = async run => run(new Proxy({}, { get: () => table }))
    prisma.client.findUnique = async () => ({ id: "c1", credits: 0 })
    prisma.client.findFirst = async () => ({ id: "c1", credits: 0 })
    prisma.agencyMember.findUnique = async () => member
    prisma.agencyMember.findFirst = async () => (member?.status === "active" ? { id: "m1", ...member } : null)
}

let server
let baseUrl
before(async () => {
    Object.defineProperty(supabaseAdmin, "auth", {
        configurable: true,
        value: { getUser: async () => ({ data: { user: authUser }, error: null }) },
    })
    const app = express()
    app.use(express.json(), (req, res, next) => {
        req.capabilities = { clientListings: true }
        next()
    })
    app.use("/uploads", uploadsRouter)
    server = http.createServer(app)
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
    baseUrl = `http://127.0.0.1:${server.address().port}/uploads`
})
after(() => {
    delete supabaseAdmin.auth
    server.closeAllConnections()
    server.close()
})
afterEach(() => {
    prisma.$transaction = originals.transaction
    prisma.client.findUnique = originals.clientFindUnique
    prisma.client.findFirst = originals.clientFindFirst
    prisma.agencyMember.findUnique = originals.memberFindUnique
    prisma.agencyMember.findFirst = originals.memberFindFirst
})

const send = async (method, path, body) => {
    const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { authorization: "Bearer t", "content-type": "application/json" },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(2000),
    })
    return { status: response.status, message: (await response.json()).message }
}
const SUSPENDED = { agencyId: "a1", role: "agent", status: "suspended" }

test("a refused delete is answered with 403", async () => {
    signInAs({ role: "CLIENT", member: SUSPENDED })
    assert.deepEqual(await send("DELETE", "/img1"), { status: 403, message: "unauthorized" })
})

test("a refused rotation is answered with 403", async () => {
    signInAs({ role: "CLIENT", member: SUSPENDED })
    const originalKey = "uploads/agency-a1/img1/v1/original-x.jpg"
    const image = { id: "img1", originalKey, s3Urls: [originalKey] }
    assert.deepEqual(await send("PATCH", "/rotate", { image, direction: "left" }), {
        status: 403,
        message: "unauthorized",
    })
})

test("an upload without a file is answered with 400", async () => {
    signInAs({ role: "CLIENT" })
    assert.deepEqual(await send("POST", "/"), { status: 400, message: "validationFailed" })
})

test("agency accounts are turned away before the photo code runs, also active agents", async () => {
    signInAs({ role: "AGENCY", member: { agencyId: "a1", role: "agent", status: "active" } })
    assert.deepEqual(await send("DELETE", "/img1"), { status: 403, message: "forbidden" })
})
