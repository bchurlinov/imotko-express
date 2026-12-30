import { Router } from "express"
import { param } from "express-validator"
import { validateRequest } from "#middlewares/validate_request.js"
import { clientListingsGuard } from "#middlewares/client_listings_guard.js"
import {
    deleteImageController,
    rotateImageController,
    uploadFiles,
    uploadImagesController,
} from "#controllers/uploads/uploads.controller.js"
import { clientListingErrorResponder } from "#controllers/client/client_listing_response.js"
import { asyncHandler } from "#utils/helpers/async_handler.js"

const router = Router()

router.use(clientListingsGuard)
// SECURITY(R2-12): the handlers refuse by throwing, and Express 4 does not catch errors from async handlers. A refused request
// got no answer and became an unhandled rejection, on which app.js shuts the whole API down: one signed-in client could stop
// it with an empty rotate request. asyncHandler passes the error to clientListingErrorResponder, which sends the 403.
router.post("/", uploadFiles, asyncHandler(uploadImagesController))
router.patch("/rotate", asyncHandler(rotateImageController))
router.delete(
    "/:id",
    [param("id").isString().trim().notEmpty().isLength({ max: 200 })],
    validateRequest,
    asyncHandler(deleteImageController)
)
router.use(clientListingErrorResponder)

export default router
