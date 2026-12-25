// App settings you may need to change. Nothing secret lives here.
export const APP_NAME = 'Hisaab';
export const APP_VERSION = '20';   // shown at the bottom of Settings; bump together with CACHE in sw.js

// Supabase project (Settings → API). The publishable key is meant to be public:
// the database rules (supabase/schema.sql) decide who can see what.
// Leave empty to run the app on this device only (no accounts, no sharing).
export const SUPABASE_URL = 'https://ozmmsrdnorhynscdpnqz.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_TT9_wXD29-YscesCGlRU1g_qWAjoyvB';

// Length of the sign-in code in the email. Must match Supabase → Authentication → Sign In / Providers →
// Email → "Email OTP Length" (Supabase allows 6 to 10). The app sends the code by itself at this length.
export const OTP_LENGTH = 6;
