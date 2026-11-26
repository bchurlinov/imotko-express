import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createWebApprover } from "./approve.js"

const respond = (status, body = {}) => ({ ok: status >= 200 && status < 300, status, json: async () => body })
const request = { propertyId: "p1", contentUpdatedAt: 1000 }

const setup = responses => {
    const calls = []
    const queue = [...responses]
    const logs = []
    const logger = { error: (event, fields) => logs.push({ event, fields }) }
    const approve = createWebApprover({
        webUrl: "https://imotko.mk",
        internalSecret: "internal-secret",
        fetchImpl: async (url, init) => {
            calls.push({ url, init })
            const next = queue.shift()
            if (next instanceof Error) throw next
            return next
        },
        sleep: async () => {},
        logger,
    })
    return { approve, calls, logs }
}

describe("createWebApprover", () => {
    test("POSTs the revision with the internal secret and returns approved", async () => {
        const { approve, calls } = setup([respond(200, { status: "approved" })])

        assert.equal(await approve(request), "approved")
        assert.equal(calls[0].url, "https://imotko.mk/api/internal/property-auto-approve")
        assert.equal(calls[0].init.method, "POST")
        assert.equal(calls[0].init.headers["X-Imotko-Internal-Secret"], "internal-secret")
        assert.deepEqual(JSON.parse(calls[0].init.body), request)
        assert.ok(calls[0].init.signal instanceof AbortSignal)
    })

    test("returns skipped when the web refuses a changed listing", async () => {
        const { approve } = setup([respond(200, { status: "skipped" })])
        assert.equal(await approve(request), "skipped")
    })

    test("retries once after a 5xx", async () => {
        const recovered = setup([respond(500), respond(200, { status: "approved" })])
        assert.equal(await recovered.approve(request), "approved")

        const down = setup([respond(500), respond(500), respond(200, { status: "approved" })])
        assert.equal(await down.approve(request), "failed")
        assert.equal(down.calls.length, 2)
    })

    test("does not retry a 4xx", async () => {
        const { approve, calls } = setup([respond(404, { status: "not_found" })])
        assert.equal(await approve(request), "failed")
        assert.equal(calls.length, 1)
    })

    test("never rejects on network errors and logs no body, message or secret", async () => {
        const error = new TypeError("fetch https://imotko.mk internal-secret")
        const { approve, calls, logs } = setup([error, error])

        assert.equal(await approve(request), "failed")
        assert.equal(calls.length, 2)
        assert.deepEqual(logs[0], {
            event: "property_auto_approve_failed",
            fields: { propertyId: "p1", attempt: 1, errorCode: "TypeError" },
        })
        assert.equal(JSON.stringify(logs).includes("internal-secret"), false)
    })

    test("an unreadable success body is a failure", async () => {
        const { approve } = setup([
            {
                ok: true,
                status: 200,
                json: async () => {
                    throw new SyntaxError("html")
                },
            },
            respond(200, { status: "skipped" }),
        ])
        assert.equal(await approve(request), "skipped")
    })
})
