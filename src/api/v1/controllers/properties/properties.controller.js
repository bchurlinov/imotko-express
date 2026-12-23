import { asyncHandler } from "#utils/helpers/async_handler.js"
import { getPropertiesService, getPropertyService } from "#services/properties/properties.service.js"
import { getIpAddress } from "#utils/auth/ip_address.js"

/**
 * Controller to get properties
 * @param {import('express').Request} req - Express request object
 * @param {import('express').Response} res - Express response object
 * @param {import('express').NextFunction} next - Express next function
 * @returns {Promise<void>}
 */
export const getPropertiesController = asyncHandler(async (req, res) => {
    // SECURITY(LIMIT-01): anyone can call this route, so it always runs with the public read limits.
    const properties = await getPropertiesService(req.query, {
        capabilities: req.capabilities,
        publicReadLimits: true,
    })
    return res.status(200).json(properties)
})

/**
 * Controller to get property by ID
 * @param {import('express').Request} req - Express request object
 * @param {import('express').Response} res - Express response object
 * @param {import('express').NextFunction} next - Express next function
 * @returns {Promise<void>}
 */
export const getPropertyByIdController = async (req, res) => {
    const property = await getPropertyService(
        req.params.id,
        {
            ip: getIpAddress(req),
            clientId: req.user?.clientId ?? null,
        },
        { capabilities: req.capabilities, viewerSupabaseUserId: req.viewerSupabaseUserId }
    )
    return res.status(200).json(property)
}
