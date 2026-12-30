-- Imotko seller listings (2026-12-30): admins post properties for owners, with Imotko as the seller.
-- Only adds things. Run it right before the release: until the new website is live, the old one lists "Imotko" among the
-- agencies, and its agency page breaks because the seller has no phone.

-- Private link to the owner's contact record (Outreach -> Owners). Never shown outside the admin pages.
-- Deleting the contact record clears the link and keeps the listing.
ALTER TABLE "Property" ADD COLUMN "outreachOwnerId" TEXT;

CREATE INDEX "Property_outreachOwnerId_idx" ON "Property"("outreachOwnerId");

ALTER TABLE "Property" ADD CONSTRAINT "Property_outreachOwnerId_fkey"
    FOREIGN KEY ("outreachOwnerId") REFERENCES "OutreachOwner"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The seller of these listings. The id is fixed: src/constants/imotko_seller.js (website) and
-- src/config/imotkoSeller.config.js (Express) read the same one. No phone, no owner user, no members, and agency
-- emails are switched off, so a buyer's message shows only in the admin dashboard.
INSERT INTO "Agency" ("id", "status", "imotkoApproved", "emailNotificationsEnabled", "name", "slug", "email", "address", "owner", "logo", "updatedAt")
VALUES (
    'imotko-seller',
    'APPROVED',
    false,
    false,
    'Imotko',
    'imotko',
    'contact@imotko.mk',
    '',
    '',
    '{"sizes":{"small":"https://imotko.mk/icons/logo_default.png","medium":"https://imotko.mk/icons/logo_default.png","large":"https://imotko.mk/icons/logo_default.png"}}'::jsonb,
    CURRENT_TIMESTAMP
)
ON CONFLICT ("id") DO NOTHING;
