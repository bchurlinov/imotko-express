import prisma from "#database/client.js"
import { normalizeUrl } from "#utils/url/normalizeUrl.js"
import { withCache } from "#utils/cache/index.js"
import { CACHE_TTL } from "#config/cache.config.js"

/**
 * Fields loaded for an agency website, shared by the referer lookup and the dev id lookup so both
 * resolve to the same shape. The Referer header is trivial to forge, so this response counts as public.
 */
export const AGENCY_WEBSITE_SELECT = {
    agencyMembers: {
        orderBy: {
            updatedAt: "desc",
        },
        select: {
            id: true,
            position: true,
            user: { select: { name: true, lastName: true, phone: true } },
        },
    },
    id: true,
    name: true,
    logo: true,
    social: true,
    description: true,
    address: true,
    location: true,
    email: true,
    phone: true,
    websiteSettings: true,
    testimonials: true,
    partners: {
        orderBy: {
            sortOrder: "asc",
        },
    },
}

/**
 * Retrieves an agency by matching the referer domain against agency website URLs
 *
 * @param {string} referer - The referer URL to match against
 * @returns {Promise<Object|null>} The matched agency object or null if not found
 *
 * @example
 * const agency = await getAgencyByReferer('https://example-agency.com/page');
 *
 * @note Performance Optimization:
 * For better performance with large datasets, consider adding a database index:
 * CREATE INDEX idx_agency_website ON "Agency" ((social->>'website'));
 *
 * This index would significantly speed up queries when matching referer domains.
 */
async function _getAgencyByReferer(referer) {
    const normalizedReferer = normalizeUrl(referer)
    if (!normalizedReferer) return null

    // First, find agencies with websites using raw query for the regex matching
    // SECURITY: an agency can type any address into its own profile (social.website), also one that belongs to another
    // agency. When two agencies claim the same domain, the one whose websiteUrl matches wins, because only a platform
    // admin can set websiteUrl. Before, the lowest id won, so an older agency could take over a newer agency's website,
    // including the leads from its contact form. With a single match the result is the same as before.
    const matchingAgencies = await prisma.$queryRaw`
        SELECT "Agency".id
        FROM "Agency"
        LEFT JOIN "AgencyWebsiteSettings" settings ON settings."agencyId" = "Agency".id
        WHERE social IS NOT NULL
          AND social->>'website' IS NOT NULL
          AND social->>'website' != ''
          AND LOWER(
              REGEXP_REPLACE(
                  REGEXP_REPLACE(social->>'website', '^https?://(www\\.)?', ''),
                  '/.*$', ''
              )
          ) = LOWER(${normalizedReferer})
        ORDER BY
          CASE
              WHEN LOWER(REGEXP_REPLACE(settings."websiteUrl", '^https?://(www\\.)?', '')) = LOWER(${normalizedReferer})
              THEN 0
              ELSE 1
          END,
          "Agency".id ASC
        LIMIT 1
    `

    if (!matchingAgencies.length) return null

    return prisma.agency.findUnique({
        where: { id: matchingAgencies[0].id },
        select: AGENCY_WEBSITE_SELECT,
    })
}

// Export cached version
export const getAgencyByReferer = withCache(_getAgencyByReferer, {
    keyPrefix: "getAgencyByReferer",
    ttl: CACHE_TTL.getAgencyByReferer, // 5 minutes
})

/**
 * Loads an agency straight by id, uncached. Local development only: lets an agency website running on
 * localhost pick any agency without editing `social.website`. Never call it from a production path.
 *
 * @param {string} id - Agency id
 * @returns {Promise<Object|null>} The agency or null if not found
 */
export async function getAgencyById(id) {
    if (!id) return null

    return prisma.agency.findUnique({
        where: { id },
        select: AGENCY_WEBSITE_SELECT,
    })
}
