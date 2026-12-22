import { Router } from "express"
import { body } from "express-validator"
import { validateRequest } from "#middlewares/validate_request.js"
import { inquiryRateLimit } from "#middlewares/inquiryRateLimit.js"
import { postContactRequestController } from "#controllers/inquiries/inquiries.controller.js"

const router = Router()

const phoneRegex = /^[\+]?[(]?[0-9]{1,4}[)]?[-\s]?[(]?[0-9]{1,4}[)]?[-\s]?[0-9]{1,9}$/
const normalizeSingleLine = value => String(value).trim().replace(/\s+/g, " ")
const normalizeMultiline = value => String(value).trim().replace(/\r\n/g, "\n")

const normalizePrice = value => {
    if (typeof value === "number") return value
    if (typeof value === "string") {
        const trimmedValue = value.trim()
        if (!trimmedValue) return Number.NaN

        return Number(trimmedValue)
    }

    return Number.NaN
}

// SECURITY: this form is public and each request ends up in an email. Without a maximum, one request could carry up to
// 1 MB of text. The limits are far above what a real person writes.
const MAX_SHORT_TEXT = 300
const MAX_MESSAGE = 10000

router.post(
    "/contact-request",
    [
        body("helpType")
            .isString()
            .withMessage("Невалиден тип на помош.")
            .customSanitizer(normalizeSingleLine)
            .notEmpty()
            .withMessage("Тип на помош е задолжителна.")
            .isLength({ max: MAX_SHORT_TEXT })
            .withMessage("Текстот е предолг."),
        body("category")
            .isString()
            .withMessage("Невалидна категорија.")
            .customSanitizer(normalizeSingleLine)
            .notEmpty()
            .withMessage("Категорија е задолжителна.")
            .isLength({ max: MAX_SHORT_TEXT })
            .withMessage("Текстот е предолг."),
        // Price and size are optional in the mobile wizard, which sends null when they are left empty.
        body("price")
            .optional({ values: "falsy" })
            .customSanitizer(normalizePrice)
            .custom(value => Number.isFinite(value))
            .withMessage("Невалидна цена."),
        body("size")
            .optional({ values: "falsy" })
            .isNumeric()
            .withMessage("Невалидна големина.")
            .customSanitizer(normalizeSingleLine)
            .notEmpty()
            .withMessage("Големина е задолжителна."),
        body("location")
            .isString()
            .withMessage("Невалидна локација.")
            .customSanitizer(normalizeSingleLine)
            .notEmpty()
            .withMessage("Локација е задолжителна.")
            .isLength({ max: MAX_SHORT_TEXT })
            .withMessage("Текстот е предолг."),
        body("name")
            .isString()
            .withMessage("Невалидно име")
            .customSanitizer(normalizeSingleLine)
            .notEmpty()
            .withMessage("Име е задолжително")
            .isLength({ max: MAX_SHORT_TEXT })
            .withMessage("Текстот е предолг."),
        body("email")
            .customSanitizer(value => (value ? String(value).trim() : ""))
            .custom(value => {
                if (value === "") return true
                return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
            })
            .withMessage("Невалидна е-пошта.")
            .isLength({ max: MAX_SHORT_TEXT })
            .withMessage("Невалидна е-пошта."),
        body("phone")
            .isString()
            .withMessage("Невалиден телефонски број.")
            .customSanitizer(normalizeSingleLine)
            .notEmpty()
            .withMessage("Телефон е задолжително")
            .matches(phoneRegex)
            .withMessage("Невалиден формат на телефонски број."),
        body("message")
            .isString()
            .withMessage("Невалидна порака.")
            .customSanitizer(normalizeMultiline)
            .notEmpty()
            .withMessage("Порака е задолжително.")
            .isLength({ max: MAX_MESSAGE })
            .withMessage("Пораката е предолга."),
    ],
    inquiryRateLimit,
    validateRequest,
    postContactRequestController
)

export default router
