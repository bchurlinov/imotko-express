// Shared by the review call and the stored result, without pulling the model SDK into the decision.
export const REVIEW_MODEL = "gpt-6.1-terra"

// Every photo a buyer sees should be reviewed. Low-detail images cost little, so the review takes this many; a listing
// with more stays for the admin (property_review_decision.js "photos_not_all_reviewed").
export const REVIEW_MAX_PHOTOS = 30
