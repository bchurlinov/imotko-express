import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import { Router } from "express"
import rateLimit from "express-rate-limit"
import { sharedRateLimitOptions } from "#config/rateLimit.config.js"
import { createMcpTokenGuard } from "#middlewares/mcp_token.js"
import { createImotkoMcpServer } from "#services/mcp/mcp_server.js"

/**
 * Router for the read-only MCP endpoint (POST /mcp).
 * @param {object} options
 * @param {object} options.reads - Read functions from createMcpReads
 * @param {NodeJS.ProcessEnv} [options.env] - Environment that holds MCP_READ_TOKEN
 * @param {() => import('express-rate-limit').Store | undefined} [options.createStore] - Rate limit store factory
 * @returns {Router} Router to mount at /mcp
 */
export const createMcpRouter = ({ reads, env = process.env, createStore = () => undefined }) => {
    const router = Router()

    // Before the token check, so guessing tokens is limited too.
    router.use(
        rateLimit({
            ...sharedRateLimitOptions,
            windowMs: 60 * 1000,
            max: 120,
            store: createStore(),
            standardHeaders: true,
            legacyHeaders: false,
            keyGenerator: req => `ip:${req.ip}`,
            handler: (req, res) => res.status(429).json({ data: null, code: 429, message: "tooManyRequests" }),
        })
    )
    router.use(createMcpTokenGuard({ env }))

    // Stateless: nothing is kept between requests, so redeploys and extra replicas need no session handling.
    router.post("/", async (req, res, next) => {
        const server = createImotkoMcpServer({ reads })
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
        res.on("close", () => {
            transport.close()
            server.close()
        })

        try {
            await server.connect(transport)
            await transport.handleRequest(req, res, req.body)
        } catch (error) {
            next(error)
        }
    })

    router.all("/", (req, res) =>
        res.set("Allow", "POST").status(405).json({ data: null, code: 405, message: "methodNotAllowed" })
    )

    return router
}
