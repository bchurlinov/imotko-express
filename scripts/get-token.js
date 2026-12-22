import "dotenv/config"

// SECURITY: the login used to be written in this file. The repository is public, so anyone could sign in with it. The
// values now come from the environment. Removing them here does not remove them from git history: that account's password
// has to be changed too.
const { SUPABASE_URL, SUPABASE_ANON_KEY, TEST_USER_EMAIL: EMAIL, TEST_USER_PASSWORD: PASSWORD } = process.env

if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !EMAIL || !PASSWORD) {
    console.error("Set SUPABASE_URL, SUPABASE_ANON_KEY, TEST_USER_EMAIL and TEST_USER_PASSWORD first")
    process.exit(1)
}

async function getToken() {
    try {
        const response = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
            method: "POST",
            headers: {
                apikey: SUPABASE_ANON_KEY,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                email: EMAIL,
                password: PASSWORD,
            }),
        })

        const data = await response.json()

        if (data.access_token) {
            console.log("\n✅ Access Token:\n")
            console.log(data.access_token)
            console.log("\n📋 Copy and use in Postman:\n")
            console.log(`Bearer ${data.access_token}`)
            console.log(`\n⏰ Expires in: ${data.expires_in} seconds\n`)
        } else {
            console.error("❌ Error:", data)
        }
    } catch (error) {
        console.error("❌ Failed to get token:", error)
    }
}

getToken()
