import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import {
    AgencyApprovalStatus,
    AgencyPlan,
    LeadIntent,
    PropertyListingType,
    PropertyStatus,
    PropertyType,
} from "#generated/prisma/enums.ts"

const LOAD_ERROR = "Could not load this data."

const paging = {
    page: z.number().int().min(1).default(1),
    limit: z.number().int().min(1).max(50).default(20).describe("Rows per page, 50 at most"),
}

const location = z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
        "Full name of a city or municipality, for example Скопје, Ohrid or Гази Баба. A city includes its municipalities."
    )

const date = z
    .union([z.string().date(), z.string().datetime({ offset: true })])
    .transform(value => new Date(value))
    .optional()

// strict() turns a misspelled filter into an error. Without it the filter is dropped and every row comes back.
const input = shape => z.object(shape).strict()

const asText = (text, isError = false) => ({ content: [{ type: "text", text }], isError })

/**
 * Builds the MCP server with its five read-only tools.
 * @param {object} options
 * @param {object} options.reads - Read functions from createMcpReads
 * @returns {McpServer} Server, one per request
 */
export const createImotkoMcpServer = ({ reads }) => {
    const server = new McpServer({ name: "imotko", version: "1.0.0" })

    const addTool = ({ name, title, description, inputSchema, read, emptyMessage }) => {
        server.registerTool(
            name,
            { title, description, inputSchema, annotations: { readOnlyHint: true } },
            async args => {
                try {
                    const result = await read(args)
                    if (result === null) return asText(emptyMessage(args), true)
                    return asText(JSON.stringify(result))
                } catch (error) {
                    // The SDK sends a thrown error's message to the client, and Prisma messages describe the database.
                    console.error(`[mcp] ${name} failed`, error)
                    return asText(LOAD_ERROR, true)
                }
            }
        )
    }

    addTool({
        name: "search_properties",
        title: "Search properties",
        description:
            "Search property listings on imotko.mk, newest first. Returns the total and one page of rows. Only published listings unless status is set. Price 0 means the price is on request; a price filter leaves those out. Check priceUnit before comparing prices. Agency listings include code, the agency's internal code (шифра), or null when it has none.",
        inputSchema: input({
            location,
            listingType: z.nativeEnum(PropertyListingType).optional(),
            type: z.nativeEnum(PropertyType).optional(),
            status: z.nativeEnum(PropertyStatus).default(PropertyStatus.PUBLISHED),
            agencyId: z.string().optional(),
            priceFrom: z.number().min(0).optional(),
            priceTo: z.number().min(0).optional(),
            sizeFrom: z.number().min(0).optional().describe("Square meters"),
            sizeTo: z.number().min(0).optional().describe("Square meters"),
            ...paging,
        }),
        read: reads.searchProperties,
    })

    addTool({
        name: "get_property",
        title: "Get a property",
        description:
            "Get one listing by id, in any status, with its description, view count and favorite count. Agency listings also include code, the agency's internal code (шифра), and photos, the URLs of the first 8 photos with the cover first. Does not add a view.",
        inputSchema: input({ id: z.string().min(1) }),
        read: reads.getProperty,
        emptyMessage: ({ id }) => `No property with id "${id}".`,
    })

    addTool({
        name: "search_agencies",
        title: "Search agencies",
        description:
            "Search real estate agencies, newest first, with plan, credits and number of published listings. Contact details are not included. Only approved agencies unless status is set.",
        inputSchema: input({
            query: z.string().trim().min(1).optional().describe("Part of the agency name"),
            status: z.nativeEnum(AgencyApprovalStatus).default(AgencyApprovalStatus.APPROVED),
            plan: z.nativeEnum(AgencyPlan).optional(),
            ...paging,
        }),
        read: reads.searchAgencies,
    })

    addTool({
        name: "list_leads",
        title: "List leads",
        description:
            "List buyer, seller and renter leads, newest first. Includes inactive leads unless isActive is set. Names and contact details are never included.",
        inputSchema: input({
            intent: z.nativeEnum(LeadIntent).optional(),
            location,
            isActive: z.boolean().optional(),
            createdFrom: date.describe("From this date, for example 2026-12-01"),
            createdTo: date.describe("Before this date; the date itself is not included"),
            ...paging,
        }),
        read: reads.listLeads,
    })

    addTool({
        name: "get_admin_stats",
        title: "Get admin stats",
        description:
            "Get what is waiting for an admin, activity in the last 7 days against the 7 days before, and overall totals.",
        inputSchema: input({}),
        read: reads.getAdminStats,
    })

    return server
}
