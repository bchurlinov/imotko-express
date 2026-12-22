import assert from "node:assert/strict"
import test from "node:test"
import { getIpAddress } from "./ip_address.js"

test("ignores addresses the caller writes into headers", () => {
    const headers = { "x-forwarded-for": "9.9.9.9", "x-real-ip": "8.8.8.8" }
    assert.equal(getIpAddress({ ip: "1.1.1.1", headers, get: name => headers[name] }), "1.1.1.1")
})

test("falls back to the socket, then to Unknown", () => {
    assert.equal(getIpAddress({ socket: { remoteAddress: "127.0.0.1" } }), "127.0.0.1")
    assert.equal(getIpAddress({}), "Unknown")
})
