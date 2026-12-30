import { Router } from "express"
import { param } from "express-validator"
import { validateRequest } from "#middlewares/validate_request.js"
import { clientListingsGuard } from "#middlewares/client_listings_guard.js"
import {
    bumpClientPropertyController,
    createClientPropertyController,
    deleteClientPropertyController,
    getClientPropertyController,
    listClientPropertiesController,
    setAgencyContactController,
    setClientPropertyVisibilityController,
    updateClientPropertyController,
} from "#controllers/client/client_properties.controller.js"
import { clientListingErrorResponder } from "#controllers/client/client_listing_response.js"
import { asyncHandler } from "#utils/helpers/async_handler.js"

const router = Router()
const id = param("id").isString().trim().notEmpty().isLength({ max: 200 })
router.use(clientListingsGuard)
// RELIABILITY(API-01): the handlers refuse by throwing, and Express 4 does not catch errors from async handlers. A refused
// request got no answer and became an unhandled rejection, on which app.js shuts the whole API down: one signed-in client could
// stop it by opening a listing that does not exist. asyncHandler passes the error to clientListingErrorResponder, which answers.
router.get("/properties", asyncHandler(listClientPropertiesController))
router.get("/properties/:id", [id], validateRequest, asyncHandler(getClientPropertyController))
router.post("/properties", asyncHandler(createClientPropertyController))
router.put("/properties/:id", [id], validateRequest, asyncHandler(updateClientPropertyController))
router.delete("/properties/:id", [id], validateRequest, asyncHandler(deleteClientPropertyController))
router.patch("/properties/:id/visibility", [id], validateRequest, asyncHandler(setClientPropertyVisibilityController))
router.patch("/properties/:id/agency-contact", [id], validateRequest, asyncHandler(setAgencyContactController))
router.patch("/properties/:id/restart", [id], validateRequest, asyncHandler(bumpClientPropertyController))
router.use(clientListingErrorResponder)
export default router
