import { PropertyAiStatus, PropertyStatus } from "#generated/prisma/enums.ts"

// A content save stamps both columns from one Date, so `updatedAt` stays a valid AI job baseline for the caller.
// `contentUpdatedAt` moves only here; approve, bump, renew and the AI write leave it alone.
export const contentStamp = (now = new Date()) => ({ updatedAt: now, contentUpdatedAt: now })

// A PENDING listing whose agency or seller changed its content outside the edit form (a photo rotated) has lost its
// review: back to aiStatus PENDING, so the worker's sweep reviews what is there now. The sweep's 15-minute wait also
// folds a burst of rotations into one run. Admin changes are not reviewed.
export const reviewAgain = ({ status, isAdmin }) =>
    !isAdmin && status === PropertyStatus.PENDING ? { aiStatus: PropertyAiStatus.PENDING } : {}
