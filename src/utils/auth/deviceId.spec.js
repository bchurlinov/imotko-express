import assert from "node:assert/strict"
import test from "node:test"
import { createDeviceToken, readDeviceId } from "./deviceId.js"

const ENV = { RATE_LIMIT_ID_SECRET: "d".repeat(64) }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

test("a created token reads back to its own random id", () => {
    const token = createDeviceToken(ENV)
    const id = readDeviceId(token, ENV)
    assert.match(id, UUID)
    assert.ok(token.startsWith(`${id}.`))
    assert.notEqual(readDeviceId(createDeviceToken(ENV), ENV), id)
})

test("made-up, changed or malformed tokens are not accepted", () => {
    const [id, signature] = createDeviceToken(ENV).split(".")
    const [otherId] = createDeviceToken(ENV).split(".")
    const otherSecret = createDeviceToken({ RATE_LIMIT_ID_SECRET: "e".repeat(64) })
    const values = [
        `${otherId}.${signature}`,
        `${id}.${signature.slice(1)}`,
        `${id}.${"A".repeat(signature.length)}`,
        `${id}.`,
        id,
        otherSecret,
        [`${id}.${signature}`],
        "",
        undefined,
    ]
    for (const value of values) assert.equal(readDeviceId(value, ENV), null, String(value))
})

test("without a secret of at least 32 characters nothing is created or accepted", () => {
    const token = createDeviceToken(ENV)
    for (const env of [{}, { RATE_LIMIT_ID_SECRET: "" }, { RATE_LIMIT_ID_SECRET: "x".repeat(31) }]) {
        assert.equal(createDeviceToken(env), null)
        assert.equal(readDeviceId(token, env), null)
    }
})
