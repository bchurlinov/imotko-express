import { PropertyCountry } from "#generated/prisma/enums.ts"
import { PropertyLocationDictionaryByCountry } from "#shared/property_rules/dictionaries/property.js"
import { parseLocation } from "#shared/property_rules/property_location.js"

/**
 * FIX(MCP-01): locations are stored as Latin values from the dictionary ("skopje", "gazi_baba"), never as "Скопје".
 * The first version searched the stored names for the caller's text, so every Cyrillic search found nothing. Text is now
 * looked up in the dictionary first, in any of its languages.
 */

// Case, spaces, "-" and "_" do not matter: "Gazi Baba", "gazi_baba" and "GAZI-BABA" are the same place.
const normalize = text =>
    text
        .toLowerCase()
        .replace(/[\s_-]+/g, " ")
        .trim()

/** The name PropertyLocation stores: "skopje-gazi_baba" is stored as "gazi_baba", below "skopje" */
const toStoredName = (value, country) => {
    const { city, municipality } = parseLocation(value, country)
    return municipality ?? city
}

// Macedonia comes first, so it wins when a place abroad has the same name.
const countries = [
    PropertyCountry.macedonia,
    ...Object.keys(PropertyLocationDictionaryByCountry).filter(country => country !== PropertyCountry.macedonia),
]

const valuesByText = new Map()
const labelsByName = new Map()
const storedNamesByValue = new Map()

const addText = (text, value) => {
    const key = normalize(text)
    if (!valuesByText.has(key)) valuesByText.set(key, value)
}

for (const country of countries) {
    const optionsByLocale = PropertyLocationDictionaryByCountry[country]

    for (const { value, label } of optionsByLocale.mk) {
        const storedName = toStoredName(value, country)
        if (!storedNamesByValue.has(value)) storedNamesByValue.set(value, storedName)
        for (const name of [value, storedName]) if (!labelsByName.has(name)) labelsByName.set(name, label)
    }

    for (const { value, label } of Object.values(optionsByLocale).flat()) {
        const storedName = toStoredName(value, country)
        addText(value, value)
        addText(label, value)
        if (storedName === value) continue
        // A municipality is also found without its city: "Гази Баба" for "Скопје - Гази Баба".
        addText(storedName, value)
        addText(label.split(" - ").at(-1), value)
    }
}

/**
 * Finds the dictionary values for a place name. A city includes its municipalities.
 * @param {string} text - Name in any supported language, or the stored value
 * @returns {string[]} Values such as "ohrid" or "skopje-gazi_baba"; empty when the place is unknown
 */
export const findLocationValues = text => {
    const value = valuesByText.get(normalize(text))
    if (!value) return []
    const municipalities = [...storedNamesByValue]
        .filter(([other, storedName]) => storedName !== other && other.startsWith(`${value}-`))
        .map(([other]) => other)
    return [value, ...municipalities]
}

/**
 * @param {string[]} values - Dictionary values
 * @returns {string[]} Names as PropertyLocation stores them
 */
export const toStoredLocationNames = values => values.map(value => storedNamesByValue.get(value) ?? value)

/**
 * @param {string | null | undefined} name - Stored name or dictionary value
 * @returns {string | null} Macedonian label, or the name itself when the dictionary does not know it
 */
export const toLocationLabel = name => (name ? (labelsByName.get(name) ?? name) : null)
