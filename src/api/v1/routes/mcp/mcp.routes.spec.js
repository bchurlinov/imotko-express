import assert from "node:assert/strict"
import { once } from "node:events"
import test, { after, before } from "node:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import express from "express"
import { createMcpRouter } from "./mcp.routes.js"

const TOKEN = "a".repeat(64)
const AUTH = { Authorization: `Bearer ${TOKEN}` }

const received = {}
const fakeReads = {
    searchProperties: async args => {
        received.searchProperties = args
        return { total: 0, page: args.page, limit: args.limit, rows: [] }
    },
    getProperty: async () => null,
    searchAgencies: async () => ({}),
    listLeads: async args => {
        received.listLeads = args
        throw new Error("connect ECONNREFUSED db.internal")
    },
    getAdminStats: async () => ({ totals: { activeLeads: 3 } }),
}

const startServer = async env => {
    const app = express()
    app.use(express.json())
    app.use("/mcp", createMcpRouter({ reads: fakeReads, env }))
    const server = app.listen(0)
    await once(server, "listening")
    return { server, url: `http://127.0.0.1:${server.address().port}/mcp` }
}

let server
let url
let client

before(async () => {
    ;({ server, url } = await startServer({ MCP_READ_TOKEN: TOKEN }))
    client = new Client({ name: "test", version: "1.0.0" })
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: AUTH } }))
})

after(async () => {
    await client?.close()
    server?.close()
})

test("lists exactly the five tools, all marked read-only", async () => {
    const { tools } = await client.listTools()
    assert.deepEqual(tools.map(tool => tool.name).sort(), [
        "get_admin_stats",
        "get_property",
        "list_leads",
        "search_agencies",
        "search_properties",
    ])
    assert.ok(tools.every(tool => tool.annotations.readOnlyHint === true))
})

test("a tool call returns the read result as JSON", async () => {
    const result = await client.callTool({ name: "search_properties", arguments: { limit: 5 } })
    assert.deepEqual(JSON.parse(result.content[0].text), { total: 0, page: 1, limit: 5, rows: [] })
    assert.equal(received.searchProperties.status, "PUBLISHED")
})

test("a tool without inputs works", async () => {
    const result = await client.callTool({ name: "get_admin_stats", arguments: {} })
    assert.deepEqual(JSON.parse(result.content[0].text), { totals: { activeLeads: 3 } })
})

test("limit above 50 is rejected", async () => {
    const result = await client.callTool({ name: "search_properties", arguments: { limit: 51 } })
    assert.equal(result.isError, true)
})

test("a misspelled filter is rejected instead of being ignored", async () => {
    const result = await client.callTool({ name: "search_properties", arguments: { city: "Скопје" } })
    assert.equal(result.isError, true)
})

test("a database error is logged but not shown to the client", async t => {
    const log = t.mock.method(console, "error", () => {})
    const result = await client.callTool({ name: "list_leads", arguments: {} })
    assert.equal(result.isError, true)
    assert.equal(result.content[0].text, "Could not load this data.")
    assert.match(log.mock.calls[0].arguments[1].message, /ECONNREFUSED/)
})

test("lead dates reach the query as Date objects", async t => {
    t.mock.method(console, "error", () => {})
    await client.callTool({ name: "list_leads", arguments: { createdFrom: "2026-12-01" } })
    assert.deepEqual(received.listLeads.createdFrom, new Date("2026-12-01T00:00:00Z"))
    const invalid = await client.callTool({ name: "list_leads", arguments: { createdFrom: "last week" } })
    assert.notEqual(invalid.content[0].text, "Could not load this data.")
    assert.equal(invalid.isError, true)
})

test("an unknown property id says so", async () => {
    const result = await client.callTool({ name: "get_property", arguments: { id: "missing" } })
    assert.equal(result.isError, true)
    assert.match(result.content[0].text, /No property with id "missing"/)
})

test("no token is 401, GET with a token is 405", async () => {
    assert.equal((await fetch(url, { method: "POST" })).status, 401)
    const response = await fetch(url, { headers: AUTH })
    assert.equal(response.status, 405)
    assert.equal(response.headers.get("allow"), "POST")
})

test("without MCP_READ_TOKEN the endpoint does not exist", async t => {
    const off = await startServer({})
    t.after(() => off.server.close())
    assert.equal((await fetch(off.url, { method: "POST", headers: AUTH })).status, 404)
})

test("the 121st request in a minute is refused, even with a wrong token", async t => {
    const limited = await startServer({ MCP_READ_TOKEN: TOKEN })
    t.after(() => limited.server.close())
    for (let i = 0; i < 120; i++) assert.equal((await fetch(limited.url, { method: "POST" })).status, 401)
    assert.equal((await fetch(limited.url, { method: "POST" })).status, 429)
})
