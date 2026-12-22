import { supabaseAdmin } from "#utils/supabaseClient.js"
import { UserLanguage, UserRole } from "#generated/prisma/enums.ts"
import createError from "http-errors"
import prisma from "#database/client.js"
import { v4 as uuidv4 } from "uuid"
import { closeConversationsForDeletedUser } from "#services/chat/chat_lifecycle.service.js"
import { retireClientAccount } from "./retire_client_account.js"
import { findOwnedAgency, handOverMemberNotes } from "./member_account_deletion.js"

/**
 * @typedef {import("@prisma/client").User} User
 */

/**
 * @typedef {Object} CreateUserInput
 * @property {string} email - User email
 * @property {string} password - User password
 * @property {string} name - User first name
 * @property {string} [lastName] - User last name
 * @property {string} [phone] - User phone number
 * @property {string} [location] - User location
 * @property {string} [language] - User language preference
 * @property {string} [role] - User role
 * @property {Record<string, unknown>} [metadata] - Additional metadata
 */

/**
 * Check if value is a valid enum value
 * @template {Record<string, string>} T
 * @param {T} enumObject - Enum object
 * @param {string} [value] - Value to check
 * @returns {boolean}
 */
const isEnumValue = (enumObject, value) => typeof value === "string" && Object.values(enumObject).includes(value)

/**
 * Check if value is a record (plain object)
 * @param {unknown} value - Value to check
 * @returns {boolean}
 */
const isRecord = value => typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * Remove undefined values from object
 * @param {Record<string, unknown>} input - Input object
 * @returns {Record<string, unknown>}
 */
const removeUndefined = input =>
    Object.entries(input).reduce((acc, [key, value]) => {
        if (value !== undefined) acc[key] = value
        return acc
    }, {})

/**
 * @typedef {Object} SupabaseUserData
 * @property {string} id - Supabase user ID
 * @property {string} email - User email
 * @property {string} [email_confirmed_at] - Email confirmation timestamp
 * @property {Object} user_metadata - User metadata from Supabase
 * @property {string} [user_metadata.full_name] - Full name
 * @property {string} [user_metadata.name] - First name
 * @property {string} [user_metadata.avatar_url] - Avatar URL
 * @property {string} [user_metadata.picture] - Picture URL (Google)
 * @property {Object} [app_metadata] - App metadata
 * @property {string} [app_metadata.provider] - Auth provider
 */

/**
 * Find existing user or create new user from Supabase authentication data
 * @param {SupabaseUserData} supabaseUser - Supabase user object from auth response
 * @returns {Promise<{user: object}>}
 */
export const findOrCreateUserService = async supabaseUser => {
    if (!supabaseUser?.email) throw createError(400, "Invalid Supabase user data")
    const normalizedEmail = supabaseUser.email.toLowerCase()

    const name = supabaseUser.fullName || ""
    const image = supabaseUser.avatarUrl ?? null
    const emailVerified = supabaseUser.email_confirmed_at ? new Date() : null

    try {
        const user = await prisma.$transaction(async tx => {
            // True atomic INSERT ... ON CONFLICT — avoids race condition with Prisma's
            // upsert() which doesn't use native ON CONFLICT when using driver adapters.
            const userRows = await tx.$queryRaw`
                INSERT INTO "User" (id, email, name, role, image, "emailVerified", "createdAt", "updatedAt")
                VALUES (${uuidv4()}, ${normalizedEmail}, ${name}, 'CLIENT'::"UserRole", ${image}, ${emailVerified}, NOW(), NOW())
                ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email
                RETURNING id, "clientId"
            `
            const userRow = userRows[0]

            if (userRow.clientId) {
                return tx.user.findUnique({
                    where: { id: userRow.id },
                    include: { client: true, agency: true, admin: true },
                })
            }

            const clientRows = await tx.$queryRaw`
                INSERT INTO "Client" (id, "userId", "createdAt", "updatedAt")
                VALUES (${uuidv4()}, ${userRow.id}, NOW(), NOW())
                ON CONFLICT ("userId") DO UPDATE SET "updatedAt" = "Client"."updatedAt"
                RETURNING id
            `
            const clientRow = clientRows[0]

            await tx.$executeRaw`
                UPDATE "User" SET "clientId" = ${clientRow.id} WHERE id = ${userRow.id}
            `

            return tx.user.findUnique({
                where: { id: userRow.id },
                include: { client: true, agency: true, admin: true },
            })
        })

        return { data: user, message: "User loaded successfully." }
    } catch (dbError) {
        console.error("[Prisma] Failed to find or create user:", dbError)
        throw createError(500, "Failed to create user in database")
    }
}

/**
 * @param {string} userEmail - User email
 * @returns {Promise<{data: import('@prisma/client').User, message: string}>}
 */
export const getUserService = async userEmail => {
    try {
        const user = await prisma.user.findUnique({
            where: { email: userEmail },
        })

        if (!user) throw createError(404, "User not found")
        return { data: user, message: "User loaded successfully." }
    } catch (err) {
        throw err
    }
}

const BLOCKED_USER_ROLES = new Set([UserRole.ADMIN, UserRole.AGENCY])
const BLOCKED_USER_ROLE_MESSAGE = "Оваа е-пошта е веќе во употреба."

/**
 * Check whether an email can continue through the public auth preflight.
 * @param {string} email - User email
 * @returns {Promise<{allowed: boolean, message?: string, reason?: string}>}
 */
export const checkUserRoleService = async email => {
    const normalizedEmail = email.toLowerCase()
    const user = await prisma.user.findUnique({
        where: { email: normalizedEmail },
        select: { role: true },
    })

    if (!BLOCKED_USER_ROLES.has(user?.role)) return { allowed: true }

    return {
        allowed: false,
        message: BLOCKED_USER_ROLE_MESSAGE,
        reason: "ROLE_BLOCKED",
    }
}

/**
 * Create a new user in both Supabase and Prisma database
 * @param {CreateUserInput} input - User creation input
 * @returns {Promise<{user: object}>}
 */
export const createUserService = async ({
    email,
    password,
    name,
    lastName,
    phone,
    location,
    language,
    role,
    metadata,
}) => {
    if (!email || !password || !name) throw createError(400, "Email, password, and name are required")

    const normalizedEmail = email.toLowerCase()
    const existingUser = await prisma.user.findUnique({ where: { email: normalizedEmail } })
    if (existingUser) throw createError(409, "User with this email already exists")

    const resolvedLanguage = isEnumValue(UserLanguage, language) ? language : undefined
    const resolvedRole = isEnumValue(UserRole, role) ? role : UserRole.CLIENT

    const supabaseMetadataSource = {
        name,
        lastName,
        phone,
        location,
        language: resolvedLanguage,
        role: resolvedRole,
        ...(isRecord(metadata) ? metadata : {}),
    }

    const { data, error } = await supabaseAdmin.auth.admin.createUser({
        email: normalizedEmail,
        password,
        email_confirm: true,
        user_metadata: removeUndefined(supabaseMetadataSource),
        app_metadata: { role: resolvedRole },
    })

    if (error || !data?.user) {
        const statusCode = typeof error?.status === "number" ? error.status : 502
        if (statusCode === 422) throw createError(409, "Supabase user already exists")

        throw createError(statusCode, error?.message ?? "Failed to create Supabase user")
    }

    const supabaseUser = data.user

    try {
        const user = await prisma.$transaction(async tx => {
            const userData = {
                id: supabaseUser.id,
                email: normalizedEmail,
                name,
                role: resolvedRole,
            }

            if (lastName) userData.lastName = lastName
            if (phone) userData.phone = phone
            if (location) userData.location = location
            if (resolvedLanguage) userData.language = resolvedLanguage
            const avatar = buildDefaultAvatar()
            if (avatar) userData.image = avatar
            // The Supabase user above is created with email_confirm: true, so this address is confirmed; every other
            // sign-in is Google or email OTP. Decision 120a: no unverified accounts come from this path.
            if (supabaseUser.email_confirmed_at) userData.emailVerified = new Date(supabaseUser.email_confirmed_at)
            else userData.emailVerified = new Date()

            const createdUser = await tx.user.create({ data: userData })
            if (resolvedRole !== UserRole.CLIENT) return createdUser

            const client = await tx.client.create({
                data: {
                    user: {
                        connect: { id: createdUser.id },
                    },
                },
            })

            return tx.user.update({
                where: { id: createdUser.id },
                data: { clientId: client.id },
            })
        })

        return { user }
    } catch (dbError) {
        try {
            await supabaseAdmin.auth.admin.deleteUser(supabaseUser.id)
        } catch (cleanupError) {
            console.error("[Supabase] Failed to roll back user:", cleanupError)
        }

        throw dbError
    }
}

/**
 * Update existing user
 * @param {string} userId - User ID
 * @param {Object} updateData - Data to update
 * @param {string} [updateData.name] - User first name
 * @param {string} [updateData.lastName] - User last name
 * @param {string} [updateData.phone] - User phone number
 * @param {string} [updateData.location] - User location
 * @returns {Promise<{data: import('@prisma/client').User, message: string}>}
 */
export const updateUserService = async (userId, updateData, actor) => {
    if (!userId) {
        throw createError(400, "User ID is required")
    }
    if (actor?.type !== "admin" && actor?.userId !== userId) throw createError(403, "Forbidden")

    const updatePayload = removeUndefined({
        name: updateData.name,
        lastName: updateData.lastName,
        phone: updateData.phone === "" ? null : updateData.phone,
        location: updateData.location,
    })

    const nextUser = await prisma.user.update({
        where: { id: userId },
        data: updatePayload,
    })

    return { data: nextUser, message: "User updated successfully." }
}

/**
 * Delete existing user
 * @param {string} userId - User ID
 * @param {string} sessionId - Session ID
 * @returns {Promise<{data: null, message: string}>}
 */
export const deleteUserService = async (userId, actor, authenticatedSupabaseUserId) => {
    let supabaseDeleted = false

    try {
        const target = await prisma.user.findUnique({
            where: { id: userId },
            select: { id: true, supabaseUserId: true },
        })
        if (!target) throw createError(404, "User not found")
        if (actor?.type !== "admin" && actor?.userId !== userId) throw createError(403, "Forbidden")
        const supabaseUserId = actor?.type === "admin" ? target.supabaseUserId : authenticatedSupabaseUserId
        if (!supabaseUserId || (actor?.type !== "admin" && target.supabaseUserId !== supabaseUserId)) {
            throw createError(403, "Forbidden")
        }
        // Checked before the Supabase login goes, which cannot be undone: an agency owner is refused so the agency
        // keeps its owner (the web admin delete refuses the same way).
        const ownedAgency = await findOwnedAgency(prisma, userId)
        if (ownedAgency) throw createError(409, "agencyOwnerDelete")

        const { error: supabaseError } = await supabaseAdmin.auth.admin.deleteUser(supabaseUserId)
        if (supabaseError) {
            console.error("[deleteUserService] Supabase deletion failed:", supabaseError)
            // SECURITY: the provider's own text stays in the log line above, it is not for the client.
            throw createError(500, "Failed to delete user from authentication service")
        }

        supabaseDeleted = true

        await prisma.$transaction(async tx => {
            // Decision 121a: order unchanged (Supabase first); private listings are retired in the same transaction.
            const client = await tx.client.findUnique({ where: { userId }, select: { id: true } })
            await retireClientAccount(tx, { userId, clientId: client?.id || null })
            // A member's CRM notes stay with the agency; the owner takes them over.
            await handOverMemberNotes(tx, userId)
            await closeConversationsForDeletedUser(tx, userId)
            await tx.user.delete({
                where: {
                    id: userId,
                },
            })
        })

        return { data: null, message: "User deleted successfully." }
    } catch (err) {
        console.error("[deleteUserService] Error:", err)

        if (supabaseDeleted) {
            console.error(
                `[ORPHANED_USER] Supabase user deleted but database deletion failed for user ${userId}. Manual cleanup required.`
            )
        }

        if (err?.status) throw err
        throw createError(500, "Failed to delete user.")
    }
}
