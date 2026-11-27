// Kum Homi Centre — Sales Log configuration.
// The publishable key is safe to put in a public site: every table is protected by
// row-level security and two-step verification on the Supabase side.
export const SUPABASE_URL = "https://iokfstbozrbbcvngmpit.supabase.co";
export const SUPABASE_KEY = "sb_publishable_7oVdYaSG22VlDEFU5oHpDw_GHKseF9y";
export const STAFF_EMAIL_DOMAIN = "@staff.kumhomi.example.com";

// Merchant discount taken off Home Credit 0% plans, by term (same rates as the KUM Daily Report sheet).
export const HC_ZERO_RATES = { "6 months": 0.08, "9 months": 0.10, "12 months": 0.12, "18 months": 0.12 };
