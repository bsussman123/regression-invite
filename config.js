/** Regression's server. Keep it the same as in index.html's Content-Security-Policy. */
export const SERVER = "https://popwnczuuikojxfpvjoq.supabase.co";

/** The public key every copy of the app carries. It only says "this is Regression"; the server's access rules protect people's data. */
export const KEY = "sb_publishable_KJNMc4jjSlHylYHLJZWxFw_W8r08rne";

/** Ways to sign in. Turn email on once the server can email everyone, not only its own team (see docs/invite-page.md). */
export const GOOGLE = true;
export const EMAIL = false;

/** Where people can reach a person about safety. Anyone on the internet can see this, so it's empty until there's an address for it. */
export const SAFETY_EMAIL = "";
