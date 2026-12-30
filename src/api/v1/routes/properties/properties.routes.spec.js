import assert from "node:assert/strict"
import fs from "node:fs"
import { after, afterEach, before, beforeEach, test } from "node:test"
import express from "express"

// Dummy values, set before the imports so dotenv cannot load real ones. Nothing here reaches Supabase, Redis or the database.
Object.assign(process.env, {
    SUPABASE_URL: "http://127.0.0.1:9",
    SUPABASE_ANON_KEY: "test-anon-key",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
    SUPABASE_JWKS_URL: "http://127.0.0.1:9/jwks",
    DATABASE_URL: "postgresql://test:test@127.0.0.1:9/test",
    DIRECT_URL: "postgresql://test:test@127.0.0.1:9/test",
    UPSTASH_REDIS_URL: "",
})

const { default: prisma } = await import("#database/client.js")
const { errorMiddleware } = await import("#middlewares/errorMiddleware.js")
const { default: propertiesRouter } = await import("./properties.routes.js")

const originals = { findUnique: prisma.property.findUnique, viewCreate: prisma.propertyView.create }
let unhandled = []
const recordUnhandled = error => unhandled.push(error?.message ?? String(error))
let server
let baseUrl

before(async () => {
    const app = express()
    app.use("/properties", propertiesRouter)
    app.use(errorMiddleware)
    server = await new Promise(resolve => {
        const listening = app.listen(0, "127.0.0.1", () => resolve(listening))
    })
    baseUrl = `http://127.0.0.1:${server.address().port}/properties`
    process.on("unhandledRejection", recordUnhandled)
})
after(() => {
    process.off("unhandledRejection", recordUnhandled)
    server.closeAllConnections()
    server.close()
})
beforeEach(t => {
    unhandled = []
    // Keeps errLog.txt and the console clean.
    t.mock.method(fs.promises, "appendFile", async () => {})
    t.mock.method(console, "error", () => {})
})
afterEach(() => {
    prisma.property.findUnique = originals.findUnique
    prisma.propertyView.create = originals.viewCreate
})

const get = async path => {
    const response = await fetch(`${baseUrl}${path}`, { signal: AbortSignal.timeout(1000) }).catch(() => null)
    const answer = response ? { status: response.status, body: await response.json() } : "no answer"
    await new Promise(resolve => setImmediate(resolve))
    return answer
}

test("GET /properties/:id answers 500 when the database fails, without an unhandled rejection", async () => {
    prisma.property.findUnique = async () => {
        throw new Error('invalid byte sequence for encoding "UTF8": 0x00')
    }

    const answer = await get("/abc%00")

    assert.deepEqual(unhandled, [])
    assert.deepEqual(answer, { status: 500, body: { status: 500, message: "Failed to load property" } })
})

test("GET /properties/:id still answers a found and a missing listing as before", async () => {
    prisma.propertyView.create = async () => ({})
    prisma.property.findUnique = async () => ({
        id: "p1",
        agencyId: "a1",
        listingType: "for_sale",
        status: "PUBLISHED",
    })
    const found = await get("/p1")
    prisma.property.findUnique = async () => null
    const missing = await get("/p2")

    assert.equal(found.status, 200)
    assert.equal(found.body.data.id, "p1")
    assert.equal(found.body.message, "Property loaded successfully")
    assert.deepEqual(missing, { status: 200, body: { data: null, message: "Property loaded successfully" } })
    assert.deepEqual(unhandled, [])
})
