import assert from "node:assert/strict"
import test from "node:test"
import { runBackfill, toBackfillRequests } from "./backfill_untranslated_properties.js"

const row = (overrides = {}) => ({ id: "p", updatedAt: new Date(2), contentUpdatedAt: new Date(1), ...overrides })

test("asks for a text-only job at the content revision", () => {
    assert.deepEqual(toBackfillRequests([row()]), [
        { propertyId: "p", baselineUpdatedAt: 1, orderPhotos: false, review: false },
    ])
})

test("a row without contentUpdatedAt uses updatedAt", () => {
    assert.equal(toBackfillRequests([row({ contentUpdatedAt: null })])[0].baselineUpdatedAt, 2)
})

test("a dry run prints only the count and queues nothing", async () => {
    const printed = []
    await runBackfill({
        findRows: async () => [row(), row({ id: "p2" })],
        enqueue: async () => assert.fail("must not enqueue"),
        dryRun: true,
        log: line => printed.push(line),
    })

    assert.deepEqual(printed, ["2"])
})

test("queues every row and prints the count queued, continuing past a failure", async () => {
    const printed = []
    const errors = []
    const queued = []
    const count = await runBackfill({
        findRows: async () => [row(), row({ id: "p2" }), row({ id: "p3" })],
        enqueue: async request => {
            if (request.propertyId === "p2") throw Object.assign(new Error("redis://secret"), { name: "ReplyError" })
            queued.push(request.propertyId)
        },
        dryRun: false,
        log: line => printed.push(line),
        logError: (...args) => errors.push(args),
    })

    assert.equal(count, 2)
    assert.deepEqual(queued, ["p", "p3"])
    assert.deepEqual(printed, ["Queued 2 of 3"])
    assert.deepEqual(errors, [["Enqueue failed", "p2", "ReplyError"]])
})
