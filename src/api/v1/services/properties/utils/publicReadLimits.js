import { PAGE_SIZE } from "./constants.js"
import { numberValue, positiveInt } from "./paramConverters.js"

/**
 * SECURITY(LIMIT-01): GET /api/v1/properties used to return up to 500 full listings per request and had no last page,
 * so a script could copy the whole catalogue in about ten requests. These limits apply to that public route only;
 * agency websites read their own listings through /website/agency-properties and are not limited.
 */
export const PUBLIC_READ_LIMITS = { listPageSize: 50, listResults: 1000, mapResults: 300 }

/**
 * Decide how much a public request may read.
 * The app's map opens without bounds, asks for 300 and does not ask again until the user moves it. That is why asking
 * for more than a list page also counts as a map request; capping it at 50 would leave the first map almost empty.
 * @param {Record<string, unknown>} params - Query parameters
 * @returns {{ isMap: boolean, limit: number, maxPage: number }}
 */
export const resolvePublicRead = params => {
    const { listPageSize, listResults, mapResults } = PUBLIC_READ_LIMITS
    const limit = positiveInt(params.limit) ?? PAGE_SIZE
    const hasBounds = [params.north, params.south, params.east, params.west].every(
        value => numberValue(value) !== undefined
    )

    if (hasBounds || limit > listPageSize) return { isMap: true, limit: Math.min(limit, mapResults), maxPage: 1 }
    return { isMap: false, limit, maxPage: Math.ceil(listResults / limit) }
}

/**
 * Map pins and their cards need one photo and no description. Everything else stays, because installed app versions
 * read the same row shape from lists and maps.
 * @param {{ description?: unknown, photos?: unknown }} property
 * @returns {object}
 */
export const toMapRow = ({ description, ...property }) => ({
    ...property,
    photos: Array.isArray(property.photos) ? property.photos.slice(0, 1) : [],
})
