import assert from "node:assert/strict"
import test from "node:test"
import { createMcpTokenGuard, isValidMcpToken } from "./mcp_token.js"

const TOKEN = "a".repeat(64)

const run = (guard, authorization) => {
    const result = { status: null, nextCalled: false }
    const res = {
        status(code) {
            result.status = code
            return res
        },
        json(body) {
            result.body = body
            return res
        },
    }
    guard({ headers: { authorization } }, res, () => {
        result.nextCalled = true
    })
    return result
}

test("isValidMcpToken accepts only the exact token", () => {
    assert.equal(isValidMcpToken(TOKEN, TOKEN), true)
    assert.equal(isValidMcpToken("b".repeat(64), TOKEN), false)
    assert.equal(isValidMcpToken(undefined, TOKEN), false)
})

test("isValidMcpToken rejects everything while the server token is unset or short", () => {
    for (const expected of [undefined, "", "short"]) assert.equal(isValidMcpToken(expected, expected), false)
})

test("the guard answers 404 while the endpoint is off", () => {
    for (const env of [{}, { MCP_READ_TOKEN: "" }, { MCP_READ_TOKEN: "short" }]) {
        const result = run(createMcpTokenGuard({ env }), `Bearer ${env.MCP_READ_TOKEN ?? TOKEN}`)
        assert.equal(result.status, 404)
        assert.equal(result.nextCalled, false)
    }
})

test("the guard answers 401 for a missing or wrong token and continues for the right one", () => {
    const guard = createMcpTokenGuard({ env: { MCP_READ_TOKEN: TOKEN } })
    for (const authorization of [undefined, "Bearer nope", "Bearer ", TOKEN, `Basic ${TOKEN}`]) {
        const result = run(guard, authorization)
        assert.equal(result.status, 401)
        assert.equal(result.nextCalled, false)
    }
    assert.equal(run(guard, `Bearer ${TOKEN}`).nextCalled, true)
})
