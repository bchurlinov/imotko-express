import { asyncHandler } from "#utils/helpers/async_handler.js"
import { getPropertiesService } from "#services/properties/properties.service.js"
import { postAgencyContactService, postAgencyAppraisalService } from "#services/website/website.service.js"
import { getAllowedListingTypes } from "#services/website/utils/listing_types.js"

/**
 * Controller to get agency website configuration based on referer header
 * Note: The attachAgencyFromReferer middleware handles authorization and data retrieval
 * @param {import('express').Request} req - Express request object
 * @param {import('express').Response} res - Express response object
 * @param {import('express').NextFunction} next - Express next function
 * @returns {Promise<void>}
 */
export const agencyWebsiteConfigurationController = asyncHandler(async (req, res) => {
    return res.status(200).json({
        data: req.agency,
        code: 200,
        message: "Agency configuration loaded successfully.",
    })
})

/**
 * Controller to get properties
 * @param {import('express').Request} req - Express request object
 * @param {import('express').Response} res - Express response object
 * @param {import('express').NextFunction} next - Express next function
 * @returns {Promise<void>}
 */
export const getWebsiteAgencyPropertiesController = asyncHandler(async (req, res) => {
    const { f, ...otherParams } = req.query
    let decodedFilters = {}

    if (f) {
        try {
            const decodedString = Buffer.from(f, "base64").toString("utf-8")
            decodedFilters = JSON.parse(decodedString)
        } catch (error) {
            console.error("Error decoding filter parameter:", error)
        }
    }

    // SECURITY: the agency goes last so the visitor cannot replace it. It used to come first, so ?agency=<id> (or an
    // "agency" inside the f filter) returned another agency's listings, including agencies hidden from the public API,
    // because includeHiddenAgencies is on below. agencyId is only empty for the local development bypass.
    const queryParams = { ...otherParams, ...decodedFilters, ...(req.agencyId ? { agency: req.agencyId } : {}) }
    // Agency websites are scoped to their own agency by the referer middleware,
    // so hidden-agency exclusion (public API only) does not apply here.
    const agencyProperties = await getPropertiesService(queryParams, {
        includeHiddenAgencies: true,
        promoteFeatured: false,
        capabilities: req.capabilities,
        // The agency decides which rental kinds its website shows (AgencyWebsiteSettings toggles).
        listingTypes: getAllowedListingTypes(req.agency?.websiteSettings),
    })
    return res.status(200).json(agencyProperties)
})

/**
 * Controller to handle agency contact form submission
 * @param {import('express').Request} req - Express request object
 * @param {import('express').Response} res - Express response object
 * @param {import('express').NextFunction} next - Express next function
 * @returns {Promise<void>}
 */
export const postAgencyContactController = asyncHandler(async (req, res) => {
    const result = await postAgencyContactService(req.body, req.agency)

    if (!result.success) {
        return res.status(result.error.code).json({
            code: result.error.code,
            message: result.error.message,
        })
    }

    return res.status(200).json({
        code: 200,
        message: "Contact form submitted successfully",
        data: null,
        // data: result.data,
    })
})

/**
 * Controller to handle agency property appraisal request
 * @param {import('express').Request} req - Express request object
 * @param {import('express').Response} res - Express response object
 * @returns {Promise<void>}
 */
export const postAgencyAppraisalController = asyncHandler(async (req, res) => {
    const result = await postAgencyAppraisalService(req.body, req.agency)

    if (!result.success) {
        return res.status(result.error.code).json({
            code: result.error.code,
            message: result.error.message,
        })
    }

    return res.status(200).json({
        code: 200,
        message: "Appraisal request submitted successfully",
        data: null,
    })
})
