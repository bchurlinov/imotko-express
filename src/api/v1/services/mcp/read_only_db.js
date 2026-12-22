const READ_METHODS = new Set(["findMany", "findFirst", "findUnique", "count", "groupBy"])

const blocked = name => new Error(`MCP is read-only: ${name} is blocked`)

const readOnlyModel = (model, modelName) =>
    new Proxy(model, {
        get(target, method) {
            if (!READ_METHODS.has(method)) throw blocked(`${modelName}.${String(method)}`)
            return target[method].bind(target)
        },
    })

/**
 * Wraps the Prisma client so MCP tools can only read. Express's database login can write, so this wrapper is what keeps
 * the tools read-only: anything except the methods above throws, raw SQL and transactions included.
 * @param {object} db - Prisma client
 * @returns {object} Client that exposes only read methods
 */
export const createReadOnlyDb = db =>
    new Proxy(db, {
        get(target, name) {
            if (typeof name !== "string" || name.startsWith("$") || typeof target[name] !== "object") {
                throw blocked(String(name))
            }
            return readOnlyModel(target[name], name)
        },
    })
