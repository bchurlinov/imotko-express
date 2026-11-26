import assert from "node:assert/strict"
import test from "node:test"
import { contentStamp, reviewAgain } from "./content_stamp.js"

test("contentStamp sets updatedAt and contentUpdatedAt from the same Date", () => {
    const stamp = contentStamp(new Date(5))
    assert.deepEqual(stamp, { updatedAt: new Date(5), contentUpdatedAt: new Date(5) })
    assert.equal(stamp.contentUpdatedAt, stamp.updatedAt)
})

test("contentStamp defaults to now", () => {
    assert.ok(Math.abs(contentStamp().updatedAt.getTime() - Date.now()) < 1000)
})

test("reviewAgain sends a PENDING listing its agency or seller changed back to the AI step", () => {
    assert.deepEqual(reviewAgain({ status: "PENDING", isAdmin: false }), { aiStatus: "PENDING" })
})

test("reviewAgain leaves admin changes and listings in other statuses alone", () => {
    assert.deepEqual(reviewAgain({ status: "PENDING", isAdmin: true }), {})
    assert.deepEqual(reviewAgain({ status: "PUBLISHED", isAdmin: false }), {})
    assert.deepEqual(reviewAgain({ status: "DRAFT", isAdmin: false }), {})
})
