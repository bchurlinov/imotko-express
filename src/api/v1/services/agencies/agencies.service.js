import { AgencyApprovalStatus } from "#generated/prisma/enums.ts"
import prisma from "#database/client.js"
import { HIDDEN_AGENCY_IDS, isHiddenAgency } from "#config/hiddenAgencies.config.js"
import { IMOTKO_SELLER_AGENCY_ID } from "#config/imotkoSeller.config.js"

/**
 *  @typedef {import('#types/api.js').ApiResponse} ApiResponse
 *  @typedef {import('@prisma/client').Prisma.AgencyGetPayload<{ include: any }>} AgencyWithRelations
 */

/**
 * @typedef {Object} AgencyQueryParams
 * @property {string} [limit] - limit
 * @property {boolean} [shuffled] - whether to shuffle the results
 */

/**
 * SECURITY: /agencies and /agencies/:id are public, and both returned the whole Agency row. These fields are internal
 * (billing plan, credit balance, owner account, notification setting) and no app version shows them. Everything the app
 * reads, tax number included, is still returned.
 */
const INTERNAL_AGENCY_FIELDS = {
    credits: true,
    plan: true,
    planUntil: true,
    owner: true,
    ownerId: true,
    emailNotificationsEnabled: true,
}

// SECURITY: limit comes from a public URL. Without a maximum one request could load every agency.
const DEFAULT_AGENCIES_LIMIT = 50
const MAX_AGENCIES_LIMIT = 200

const toAgenciesLimit = value => {
    const limit = Number.parseInt(value, 10)
    return limit > 0 ? Math.min(limit, MAX_AGENCIES_LIMIT) : DEFAULT_AGENCIES_LIMIT
}

/**
 * Get agency details by agency ID
 * @param {string} agencyId - Agency ID
 * @returns {Promise<ApiResponse<AgencyWithRelations>>}
 */
export const getAgencyService = async agencyId => {
    try {
        if (isHiddenAgency(agencyId)) {
            return {
                data: null,
                message: "Agency details loaded successfully.",
            }
        }

        const agency = await prisma.agency.findUnique({
            where: { id: agencyId },
            omit: INTERNAL_AGENCY_FIELDS,
        })
        return {
            data: agency,
            message: "Agency details loaded successfully.",
        }
    } catch (err) {
        console.error("Error loading agency details:", err)
        throw new Error("Failed to load agency details.")
    }
}

/**
 * Get all agencies
 * @param {AgencyQueryParams} [params] - Query parameters
 * @returns {Promise<ApiResponse<AgencyWithRelations[]>>}
 */
export const getAgenciesService = async (params = {}) => {
    try {
        const { shuffled = false } = params
        const limit = toAgenciesLimit(params.limit)

        const queryParams = {
            where: {
                status: AgencyApprovalStatus.APPROVED,
                // SELLER(IMO-2): Imotko sells the listings its admins post, but it is not an agency. The app and the
                // agency sites would show it as one more agency. Its own page (getAgencyService) keeps working.
                id: { notIn: [...HIDDEN_AGENCY_IDS, IMOTKO_SELLER_AGENCY_ID] },
            },
            omit: INTERNAL_AGENCY_FIELDS,
            take: limit,
            orderBy: {
                createdAt: "desc",
            },
        }

        let agencies = await prisma.agency.findMany(queryParams)
        if (shuffled) agencies = shuffleArray(agencies).slice(0, limit)

        return {
            data: agencies,
            message: "Agencies loaded successfully.",
        }
    } catch (err) {
        console.error("Error loading agencies:", err)
        throw new Error("Failed to load agencies.")
    }
}

const shuffleArray = array => {
    const shuffled = [...array]
    for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
    }
    return shuffled
}
