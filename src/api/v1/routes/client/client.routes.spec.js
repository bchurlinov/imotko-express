import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import http from "node:http"
import { after, afterEach, before, beforeEach, test } from "node:test"
import express from "express"

// Dummy values, set before the imports so dotenv cannot load real ones. Nothing here reaches Supabase, Redis, the database
// or a website.
Object.assign(process.env, {
    SUPABASE_URL: "http://127.0.0.1:9",
    SUPABASE_ANON_KEY: "test-anon-key",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
    SUPABASE_JWKS_URL: "http://127.0.0.1:9/jwks",
    DATABASE_URL: "postgresql://test:test@127.0.0.1:9/test",
    DIRECT_URL: "postgresql://test:test@127.0.0.1:9/test",
    UPSTASH_REDIS_URL: "",
    INTERNAL_API_SECRET: "",
    REVALIDATE_SECRET: "",
})

const { default: prisma } = await import("#database/client.js")
const { supabaseAdmin } = await import("#utils/supabaseClient.js")
const { clientListingEffects } = await import("#controllers/client/client_properties.controller.js")
const { default: clientRouter } = await import("./client.routes.js")

// RELIABILITY(API-01): the handlers refuse by throwing, and Express 4 does not catch what an async handler throws. Without a
// wrapper the caller gets no answer and app.js shuts the whole API down on the unhandled rejection.
const { baseListing } = JSON.parse(
    readFileSync(new URL("../../../../shared/property_rules/shared_cases.json", import.meta.url), "utf8")
)
const photoKey = "uploads/user-u1/img1/v1/original-a.jpg"
const validBody = { ...baseListing, images: [{ id: "img1", originalKey: photoKey, s3Urls: [photoKey] }] }
const listing = {
    id: "p1",
    clientId: "c1",
    agencyId: null,
    slug: "svetol",
    status: "PUBLISHED",
    listingType: "for_sale",
    photos: [],
    propertyPlan: null,
    bumpedAt: new Date(0),
    updatedAt: new Date(0),
}
const authUser = { id: "auth-1", email: "seller@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" }

const patched = []
const patch = (target, methods) =>
    Object.entries(methods).forEach(([name, method]) => {
        patched.push([target, name, target[name]])
        target[name] = method
    })

// The guard signs the seller in with the first transaction; a create or an edit writes in the second one.
const useDatabase = ({ property = listing, write, clientRows = [{ id: "c1", credits: 0 }] } = {}) => {
    const user = { id: "u1", role: "CLIENT", supabaseUserId: authUser.id, emailVerified: new Date() }
    const signInTable = {
        findUnique: async () => user,
        findFirst: async () => null,
        findMany: async () => [],
        updateMany: async () => ({ count: 0 }),
    }
    const signInTx = new Proxy({}, { get: () => signInTable })
    const writeTx = {
        $executeRaw: async () => 1,
        property: { count: async () => 0, create: async () => ({ ...listing }), update: async () => ({ ...listing }) },
        propertyLocation: { upsert: async () => ({ id: "loc1" }) },
        propertyCategory: { upsert: async () => ({ id: "1" }) },
        propertySubcategory: { upsert: async () => ({ id: "102" }) },
        propertySubmissionReview: { deleteMany: async () => ({ count: 1 }) },
    }
    let transactions = 0
    let clientReads = 0
    patch(prisma, {
        $transaction: async run => {
            transactions += 1
            if (transactions === 1) return run(signInTx)
            return write ? write() : run(writeTx)
        },
    })
    patch(prisma.client, {
        findUnique: async () => clientRows[Math.min(clientReads++, clientRows.length - 1)],
    })
    const read = async () => (typeof property === "function" ? property() : property)
    patch(prisma.property, {
        findUnique: read,
        findFirst: read,
        findMany: async () => [await read()],
        groupBy: async () => [],
        updateMany: async () => ({ count: 1 }),
    })
    patch(prisma.agency, { findFirst: async () => null })
    patch(prisma.propertyView, { count: async () => 0 })
}

let server
let baseUrl
let unhandled = []
const recordUnhandled = error => unhandled.push(error?.message ?? String(error))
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
    app.use("/client", clientRouter)
    server = http.createServer(app)
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
    baseUrl = `http://127.0.0.1:${server.address().port}/client`
    process.on("unhandledRejection", recordUnhandled)
})
after(() => {
    process.off("unhandledRejection", recordUnhandled)
    delete supabaseAdmin.auth
    server.closeAllConnections()
    server.close()
})
beforeEach(() => {
    unhandled = []
    patch(clientListingEffects, { scheduleAi: () => {}, afterCreated: () => {} })
})
afterEach(() => {
    patched
        .splice(0)
        .reverse()
        .forEach(([target, name, original]) => (target[name] = original))
})

const NO_ANSWER = "no answer"
const send = async ({ method, path, body }) => {
    try {
        const response = await fetch(`${baseUrl}${path}`, {
            method,
            headers: { authorization: "Bearer t", "content-type": "application/json" },
            body: body && JSON.stringify(body),
            signal: AbortSignal.timeout(1000),
        })
        return { status: response.status, json: await response.json() }
    } catch (error) {
        if (error.name === "TimeoutError") return NO_ANSWER
        throw error
    }
}
const refusal = (status, message, data = null) => ({ status, json: { data, code: status, message } })
const NOT_FOUND = refusal(404, "propertyNotFound")
const missingListing = { property: null }

const ROUTES = [
    {
        method: "GET",
        path: "/properties",
        // The only refusal of this route: the client row disappears between the guard and the handler.
        refusedBy: { clientRows: [{ id: "c1", credits: 0 }, null] },
        refused: refusal(403, "unauthorized"),
        ok: [200, null],
    },
    { method: "GET", path: "/properties/p1", refusedBy: missingListing, refused: NOT_FOUND, ok: [200, null] },
    {
        method: "POST",
        path: "/properties",
        body: validBody,
        refusedBody: { ...validBody, description: "Јавете се на 070 123 456" },
        refused: refusal(400, "contactDetailsNotAllowed", { description: "contactDetailsNotAllowed" }),
        ok: [201, "clientListingSubmitted"],
    },
    {
        method: "PUT",
        path: "/properties/p1",
        body: validBody,
        refusedBy: missingListing,
        refused: NOT_FOUND,
        ok: [200, "clientListingSubmitted"],
    },
    {
        method: "DELETE",
        path: "/properties/p1",
        refusedBy: missingListing,
        refused: NOT_FOUND,
        ok: [200, "clientListingDeleted"],
    },
    {
        method: "PATCH",
        path: "/properties/p1/visibility",
        body: { visible: false },
        refusedBy: missingListing,
        refused: NOT_FOUND,
        ok: [200, "clientListingHidden"],
    },
    {
        method: "PATCH",
        path: "/properties/p1/agency-contact",
        body: { allowed: true },
        refusedBy: missingListing,
        refused: NOT_FOUND,
        ok: [200, "agencyContactAllowedSaved"],
    },
    {
        method: "PATCH",
        path: "/properties/p1/restart",
        refusedBy: missingListing,
        refused: NOT_FOUND,
        ok: [200, "propertyRestartSuccess"],
    },
]

test("every client listing route is covered here", () => {
    const registered = clientRouter.stack
        .filter(layer => layer.route)
        .map(({ route }) => `${Object.keys(route.methods)[0].toUpperCase()} ${route.path.replace(":id", "p1")}`)
    assert.deepEqual(registered.sort(), ROUTES.map(({ method, path }) => `${method} ${path}`).sort())
})

for (const { method, path, body, refusedBy, refusedBody, refused, ok } of ROUTES) {
    test(`${method} ${path}: a refusal is answered with its own status`, async () => {
        useDatabase(refusedBy)
        assert.deepEqual(await send({ method, path, body: refusedBody ?? body }), refused)
        assert.deepEqual(unhandled, [])
    })

    test(`${method} ${path}: an unexpected error is answered with the generic 500`, async t => {
        const logged = t.mock.method(console, "error", () => {})
        const databaseDown = () => {
            throw new Error("database down")
        }
        useDatabase({ property: databaseDown, write: async () => databaseDown() })
        assert.deepEqual(await send({ method, path, body }), refusal(500, "somethingWentWrong"))
        assert.deepEqual(unhandled, [])
        assert.equal(logged.mock.calls[0].arguments[1].error, "database down")
    })

    test(`${method} ${path}: a successful request keeps its answer`, async () => {
        useDatabase()
        const { status, json } = await send({ method, path, body })
        assert.deepEqual([status, json.code, json.message], [ok[0], ...ok])
        assert.deepEqual(unhandled, [])
    })
}
