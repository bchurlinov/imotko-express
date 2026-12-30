import assert from "node:assert/strict"
import fs from "node:fs"
import test from "node:test"
import express from "express"
import createError from "http-errors"
import { errorMiddleware } from "./errorMiddleware.js"

const startApp = async () => {
    const app = express()
    app.use(express.json())
    // Fails after an async hop, like a route behind the rate limiter: by then Node has destroyed the read request.
    app.post("/fail", async (req, res, next) => {
        await new Promise(resolve => setImmediate(resolve))
        next(createError(400, "Invalid body", { errors: [{ path: "price" }] }))
    })
    app.get("/late", (req, res, next) => {
        res.json({ ok: true })
        next(new Error("failed after the answer"))
    })
    app.get("/half", (req, res, next) => {
        res.write("first part")
        next(new Error("failed halfway"))
    })
    app.use(errorMiddleware)
    const server = await new Promise(resolve => {
        const listening = app.listen(0, "127.0.0.1", () => resolve(listening))
    })
    const baseUrl = `http://127.0.0.1:${server.address().port}`
    return { baseUrl, close: () => new Promise(resolve => server.close(resolve)) }
}

// Keeps errLog.txt and the console clean.
const silenceLogging = t => {
    t.mock.method(fs.promises, "appendFile", async () => {})
    t.mock.method(console, "error", () => {})
}

test("answers errors on requests whose JSON body was already read", async t => {
    silenceLogging(t)
    const app = await startApp()
    try {
        const response = await fetch(`${app.baseUrl}/fail`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ price: null }),
            signal: AbortSignal.timeout(3000),
        })
        assert.equal(response.status, 400)
        assert.deepEqual(await response.json(), {
            status: 400,
            message: "Invalid body",
            errors: [{ path: "price" }],
        })
    } finally {
        await app.close()
    }
})

const withUnhandled = async run => {
    const unhandled = []
    const record = error => unhandled.push(error?.code ?? error?.message ?? String(error))
    process.on("unhandledRejection", record)
    try {
        await run()
        await new Promise(resolve => setTimeout(resolve, 50))
    } finally {
        process.off("unhandledRejection", record)
    }
    return unhandled
}

test("an error after the answer was sent is logged and changes nothing", async t => {
    silenceLogging(t)
    const app = await startApp()
    try {
        const unhandled = await withUnhandled(async () => {
            const response = await fetch(`${app.baseUrl}/late`, { signal: AbortSignal.timeout(3000) })
            assert.equal(response.status, 200)
            assert.deepEqual(await response.json(), { ok: true })
        })
        assert.deepEqual(unhandled, [])
        const logged = fs.promises.appendFile.mock.calls.map(call => call.arguments[1])
        assert.equal(logged.length, 1)
        assert.match(logged[0], /failed after the answer/)
    } finally {
        await app.close()
    }
})

test("an error halfway through an answer closes the connection", async t => {
    silenceLogging(t)
    const app = await startApp()
    try {
        const unhandled = await withUnhandled(async () => {
            const response = await fetch(`${app.baseUrl}/half`, { signal: AbortSignal.timeout(1000) })
            // "terminated" is the closed connection; a TimeoutError would mean the caller was left waiting.
            await assert.rejects(response.text(), { name: "TypeError" })
        })
        assert.deepEqual(unhandled, [])
    } finally {
        await app.close()
    }
})

const messageFor = async (t, error) => {
    silenceLogging(t)
    let body
    const res = { locals: {}, status: () => res, json: value => (body = value) }
    await errorMiddleware(error, { method: "GET", url: "/", headers: {} }, res, () => {})
    return body.message
}

test("hides the text of unexpected crashes", async t => {
    const prismaError = Object.assign(new Error("Invalid `prisma.user.findUnique()` at db.internal"), { code: "P1001" })
    assert.equal(await messageFor(t, prismaError), "Something went wrong")
    assert.equal(await messageFor(t, new TypeError("Cannot read properties of undefined")), "Something went wrong")
})

test("keeps the messages our own code writes", async t => {
    assert.equal(await messageFor(t, new Error("Failed to load agencies.")), "Failed to load agencies.")
    assert.equal(await messageFor(t, createError(500, "Failed to load user searches")), "Failed to load user searches")
    assert.equal(await messageFor(t, createError(404, "Property not found")), "Property not found")
})
