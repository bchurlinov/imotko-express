import prisma from "#database/client.js"
import createError from "http-errors"
import { calculatePagination, createPaginationResponse } from "#utils/pagination/index.js"
import { PropertyListingType } from "#generated/prisma/enums.ts"
import { LEGACY_CAPABILITIES } from "#config/client_capabilities.js"
import { PropertyLocationDictionary, PropertyCategoryDictionary } from "#dictionaries/property/index.js"

/**
 *  @typedef {import('#types/api.js').ApiResponse} ApiResponse
 *  @typedef {import('@prisma/client').Prisma.ClientSearchGetPayload<{ include: any }>} UserSearch
 */

/**
 * Create a new client search
 * @param {string} userId - User ID from the URL, already checked against the token by requireSelfUser
 * @param {object} body - Search data
 * @param {string} [body.email] - Still sent by the app, ignored (see below)
 * @param {Array<{label: string, value: string}>} body.filters - Search filters array
 * @param {string} body.queryString - Query string for the search URL
 * @param {object} body.params - Search parameters (location, listingType, category, subCategory, etc.)
 * @param {string} [body.locale] - Preferred locale for title generation (defaults to 'mk')
 * @returns {Promise<ApiResponse<UserSearch>>}
 */
export const createUserSearchService = async (userId, body) => {
    try {
        const { filters, queryString, params, preferences } = body

        if (!queryString) throw createError(400, "Query string is required")

        // SECURITY: the account comes from the checked user id, never from body.email. The email in the body let any
        // signed-in user save searches and turn on listing alerts for someone else's account.
        const user = await prisma.user.findUnique({
            where: { id: userId },
            include: { client: true },
        })

        if (!user) throw createError(404, "User not found")
        if (!user.client) throw createError(400, "User does not have a client profile")

        let categoryData = null
        let subcategoryData = null
        let locationData = null

        if (params?.category) {
            categoryData = await prisma.propertyCategory.findUnique({
                where: { id: params.category },
            })
        }

        if (params?.subCategory) {
            subcategoryData = await prisma.propertySubcategory.findUnique({
                where: { id: params.subCategory },
            })
        }

        if (params?.location) {
            locationData = await prisma.propertyLocation.findFirst({
                where: {
                    name: {
                        equals: params.location,
                        mode: "insensitive",
                    },
                },
            })
        }

        const prepareFilters = filters?.reduce((acc, filter) => {
            acc[filter.label] = filter.value
            return acc
        }, {})

        const LOCALES = ["en", "mk", "sq"]

        const TITLE_TEMPLATES = {
            en: {
                categoryInLocation: (cat, loc) => `${cat} in ${loc}`,
                propertiesInLocation: loc => `Properties in ${loc}`,
                properties: () => "Properties",
            },
            mk: {
                categoryInLocation: (cat, loc) => `${cat} во ${loc}`,
                propertiesInLocation: loc => `Недвижности во ${loc}`,
                properties: () => "Недвижности",
            },
            sq: {
                categoryInLocation: (cat, loc) => `${cat} në ${loc}`,
                propertiesInLocation: loc => `Prona në ${loc}`,
                properties: () => "Prona",
            },
        }

        const titles = LOCALES.reduce((acc, locale) => {
            const locationLabel = params?.location
                ? PropertyLocationDictionary[locale]?.find(l => l.value === params.location)?.label
                : null
            const categoryLabel = params?.category
                ? PropertyCategoryDictionary[locale]?.find(c => c.id === params.category)?.label
                : null

            const tmpl = TITLE_TEMPLATES[locale]
            if (categoryLabel && locationLabel) acc[locale] = tmpl.categoryInLocation(categoryLabel, locationLabel)
            else if (locationLabel) acc[locale] = tmpl.propertiesInLocation(locationLabel)
            else acc[locale] = tmpl.properties()

            return acc
        }, {})

        const createdSearch = await prisma.$transaction(async tx => {
            const nextClientSearch = await tx.clientSearch.create({
                data: {
                    client: { connect: { id: user.client.id } },
                    link: "",
                    title: titles,
                    filters: prepareFilters || {},
                    receiveOffers: preferences.agencyOffers || false,
                },
            })

            if (!preferences?.matchAlerts) return nextClientSearch
            if (!nextClientSearch?.filters.category)
                throw createError(400, "Category is required for property subscription")

            const propertySubscription = {}
            if (nextClientSearch?.filters.location) propertySubscription.location = nextClientSearch.filters.location
            if (nextClientSearch?.filters.listingType)
                propertySubscription.listingType = nextClientSearch.filters.listingType
            if (nextClientSearch?.filters.category) propertySubscription.category = nextClientSearch.filters.category
            if (nextClientSearch?.filters.subCategory)
                propertySubscription.subCategory = nextClientSearch.filters.subCategory
            if (nextClientSearch?.filters.price_from)
                propertySubscription.minPrice = +nextClientSearch.filters.price_from
            if (nextClientSearch?.filters.price_to) propertySubscription.maxPrice = +nextClientSearch.filters.price_to
            if (nextClientSearch?.filters.size_from) propertySubscription.minSize = +nextClientSearch.filters.size_from
            if (nextClientSearch?.filters.size_to) propertySubscription.maxSize = +nextClientSearch.filters.size_to

            await tx.clientPropertySubscription.create({
                data: {
                    ...propertySubscription,
                    client: { connect: { id: user.client.id } },
                    clientSearch: { connect: { id: nextClientSearch.id } },
                },
            })

            return nextClientSearch
        })

        return {
            data: createdSearch,
            code: 201,
            message: "Search saved successfully",
        }
    } catch (err) {
        console.error("Error creating user search:", err)
        throw createError(500, "Failed to create user search")
    }
}

/**
 * Saved searches for listings the caller cannot open (short-term rent saved on the web, before app 1.1.0).
 * A positive JSON match, then notIn: a NOT on a JSON path would also drop every search without that key.
 * @param {string} clientId - Client ID
 * @param {{ shortTermRent?: boolean }} capabilities - req.capabilities
 * @returns {Promise<Object>} Extra where conditions
 */
const hiddenSearchesWhere = async (clientId, capabilities) => {
    if (capabilities.shortTermRent) return {}
    const hidden = await prisma.clientSearch.findMany({
        where: { clientId, filters: { path: ["listingType"], equals: PropertyListingType.short_term_rent } },
        select: { id: true },
    })
    return hidden.length ? { id: { notIn: hidden.map(search => search.id) } } : {}
}

/**
 * Get all searches for a user with pagination
 * @param {string} userId - User ID
 * @param {object} query - Query parameters
 * @param {string | number | undefined} query.page - Page number (default: 1)
 * @param {string | number | undefined} query.limit - Items per page (default: 15, max: 500)
 * @param {{ shortTermRent?: boolean }} [capabilities] - req.capabilities (defaults to legacy)
 * @returns {Promise<ApiResponse<UserSearch[]>>}
 */

export const getUserSearchesService = async (userId, query = {}, capabilities = LEGACY_CAPABILITIES) => {
    try {
        const user = await prisma.user.findUnique({
            where: { id: userId },
            include: { client: true },
        })

        if (!user) throw createError(404, "User not found")
        if (!user.client) throw createError(400, "User does not have a client profile")

        const where = { clientId: user.client.id, ...(await hiddenSearchesWhere(user.client.id, capabilities)) }

        const total = await prisma.clientSearch.count({ where })

        // Calculate pagination
        const { page, limit, skip, totalPages } = calculatePagination({
            page: query.page,
            limit: query.limit,
            total,
        })

        // Fetch paginated searches
        const searches = await prisma.clientSearch.findMany({
            where,
            orderBy: { createdAt: "desc" },
            skip,
            take: limit,
        })

        return {
            data: searches,
            code: 200,
            message: "User searches loaded successfully.",
            pagination: createPaginationResponse({
                currentPage: page,
                pageSize: limit,
                totalPages,
                total,
            }),
        }
    } catch (err) {
        console.error("Error retrieving user searches:", err)
        throw createError(500, "Failed to load user searches")
    }
}

/**
 * Delete a user search
 * @param {string} userId - User ID
 * @param {string} searchId - Search ID
 * @returns {Promise<ApiResponse<null>>}
 */
export const deleteUserSearchService = async (userId, searchId) => {
    try {
        const user = await prisma.user.findUnique({
            where: { id: userId },
            include: { client: true },
        })

        if (!user) throw createError(404, "User not found")
        if (!user.client) throw createError(400, "User does not have a client profile")

        const search = await prisma.clientSearch.findUnique({
            where: { id: searchId },
        })

        if (!search) throw createError(404, "Search not found")
        if (search.clientId !== user.client.id)
            throw createError(403, "You do not have permission to delete this search")

        await prisma.clientSearch.delete({
            where: { id: searchId },
        })

        return {
            data: null,
            code: 200,
            message: "User search deleted successfully.",
        }
    } catch (err) {
        console.error("Error deleting user search:", err)
        throw createError(500, "Failed to delete user search")
    }
}
