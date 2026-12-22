// Everything this page asks of Regression's server. The server's access rules decide what each person can see and do;
// nothing here protects anything by itself.
import { SERVER, KEY } from "./config.js";

/** The server couldn't be reached, or took too long. */
export class Offline extends Error {}

/** Nobody is signed in, or the saved sign-in no longer works. */
export class SignedOut extends Error {}

/** The server said no. [code] is its short name for the reason. */
export class Refused extends Error {
  constructor(status, body) {
    super(body.msg ?? body.message ?? `The server said ${status}`);
    this.status = status;
    this.code = body.error_code ?? body.code ?? "";
  }
}

async function call(path, { method = "GET", body, jpeg, prefer, token, photo = false } = {}) {
  const headers = { apikey: KEY };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers["Content-Type"] = "application/json";
  if (jpeg) headers["Content-Type"] = "image/jpeg";
  if (prefer) headers.Prefer = prefer;
  let response, content;
  try {
    response = await fetch(SERVER + path, { method, headers, body: jpeg ?? (body && JSON.stringify(body)), signal: AbortSignal.timeout?.(jpeg ? 60_000 : 20_000) });
    content = photo && response.ok ? await response.blob() : await response.text();
  } catch {
    throw new Offline();
  }
  if (!response.ok) throw new Refused(response.status, parse(content) ?? {});
  return photo ? content : parse(content);
}

function parse(text) {
  try { return JSON.parse(text); } catch { return null; }
}

// ---- Signing in ------------------------------------------------------------------------------------

const SAVED = "regression.session";
const now = () => Date.now() / 1000;
const read = () => parse(localStorage.getItem(SAVED));

/** Keeps a sign-in on this browser. The expiry uses this device's clock, so a clock that's wrong doesn't matter. */
function save({ access_token, refresh_token, expires_in }) {
  localStorage.setItem(SAVED, JSON.stringify({ access_token, refresh_token, expires_at: now() + Number(expires_in) }));
}

/** Who is signed in on this browser, or null. Google also passes along their name. */
export function me() {
  const session = read();
  if (!session) return null;
  const middle = session.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
  const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(middle), (c) => c.charCodeAt(0))));
  return { id: claims.sub, email: claims.email ?? "", fullName: claims.user_metadata?.full_name ?? claims.user_metadata?.name ?? "" };
}

/**
 * Finishes signing in when Google or an emailed link sends someone back here. The result arrives in the address, so it's
 * taken out of there right away. Returns "ok", "expired" or "failed", or null on a normal visit.
 */
export function finishSignIn() {
  const address = new URL(location.href);
  const result = new URLSearchParams(address.hash.slice(1));
  const failed = result.get("error_code") ?? result.get("error") ?? address.searchParams.get("error_code") ?? address.searchParams.get("error");
  if (!failed && !result.has("access_token")) return null;
  address.hash = "";
  for (const name of ["error", "error_code", "error_description"]) address.searchParams.delete(name);
  history.replaceState(null, "", address);
  if (failed) return failed === "otp_expired" ? "expired" : "failed";
  save(Object.fromEntries(result));
  return "ok";
}

/** Where to go to sign in with Google. It comes back to [returnTo]. */
export const googleAddress = (returnTo) =>
  `${SERVER}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(returnTo)}`;

/** Emails a sign-in code and link. A new email gets an account automatically. */
export const sendCode = (email, returnTo) =>
  call(`/auth/v1/otp?redirect_to=${encodeURIComponent(returnTo)}`, { method: "POST", body: { email, create_user: true } });

export async function useCode(email, code) {
  save(await call("/auth/v1/verify", { method: "POST", body: { type: "email", email, token: code } }));
}

/** Signs out on this browser only, even when the server can't be told. */
export async function signOut() {
  const token = read()?.access_token;
  localStorage.removeItem(SAVED);
  if (token) await call("/auth/v1/logout?scope=local", { method: "POST", token }).catch(() => {});
}

/** A sign-in that still works, renewed when it's about to run out or the server [rejected] it. */
async function freshToken(rejected) {
  const good = () => {
    const session = read();
    if (!session) throw new SignedOut();
    return session.access_token !== rejected && session.expires_at - now() > 60 ? session.access_token : null;
  };
  const renew = async () => {
    const token = good();
    if (token) return token;
    try {
      save(await call("/auth/v1/token?grant_type=refresh_token", { method: "POST", body: { refresh_token: read().refresh_token } }));
    } catch (e) {
      if (!(e instanceof Refused) || e.status === 429 || e.status >= 500) throw e;
      localStorage.removeItem(SAVED);
      throw new SignedOut();
    }
    return read().access_token;
  };
  // Each renewal works once, so two open tabs take turns instead of signing each other out.
  return good() ?? (navigator.locks ? navigator.locks.request(SAVED, renew) : renew());
}

/** Calls the server as the signed-in person. */
async function ask(path, options) {
  const token = await freshToken();
  try {
    return await call(path, { ...options, token });
  } catch (e) {
    if (!(e instanceof Refused) || e.status !== 401) throw e;
    return call(path, { ...options, token: await freshToken(token) });
  }
}

const run = (name, body = {}) => ask(`/rest/v1/rpc/${name}`, { method: "POST", body });

// ---- Invites and your profile ----------------------------------------------------------------------

/** Who sent an invite and whether a photo comes with it: { from_name, has_photo }, or null if it can't be used. */
export async function inviteCard(code) {
  const options = { method: "POST", body: { invite_code: code } };
  const path = "/rest/v1/rpc/invite_card";
  return (await (read() ? ask(path, options) : call(path, options)))[0] ?? null;
}

export const acceptInvite = (code) => run("accept_invite", { invite_code: code });
/** Makes an invite for one person and returns its link. It's the same link the app sends. */
export async function createInvite() {
  const [invite] = await ask("/rest/v1/invites", { method: "POST", prefer: "return=representation", body: { inviter_id: me().id } });
  return `${SERVER}/functions/v1/invite?c=${invite.code}`;
}

export const acceptTerms = (version) => run("accept_terms", { version });
export const deleteAccount = () => run("delete_my_account");

export async function profile() {
  const rows = await ask(`/rest/v1/profiles?id=eq.${me().id}&select=display_name,terms_version`);
  // The account was deleted on another device.
  if (!rows.length) throw new SignedOut();
  return rows[0];
}

export const saveName = (name) =>
  ask(`/rest/v1/profiles?id=eq.${me().id}`, { method: "PATCH", body: { display_name: name }, prefer: "return=minimal" });

// ---- Friends, photos and replies -------------------------------------------------------------------

/** Everyone you're connected with. You can only see the profiles of people you're connected with. */
export const friends = () => ask(`/rest/v1/profiles?id=neq.${me().id}&select=id,display_name&order=display_name`);

/** Photos friends shared with you in the last [days], newest first. */
export function moments(days) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  return ask(`/rest/v1/posts?author_id=neq.${me().id}&created_at=gte.${since}&select=id,author_id,storage_path,caption,created_at&order=created_at.desc&limit=100`);
}

export const photo = (path) => ask(`/storage/v1/object/authenticated/post-photos/${path}`, { photo: true });

/** The private back-and-forth about these moments, oldest first. */
export const replies = (ids) =>
  ids.length ? ask(`/rest/v1/messages?post_id=in.(${ids})&select=id,post_id,sender_id,recipient_id,body,created_at&order=created_at`) : [];

/** Sends a private reply about a moment to one person. */
export const reply = async (moment, to, body) =>
  (await ask("/rest/v1/messages", { method: "POST", prefer: "return=representation", body: { recipient_id: to, post_id: moment.id, body } }))[0];

export const markSeen = (id) =>
  ask("/rest/v1/post_views", { method: "POST", prefer: "resolution=ignore-duplicates,return=minimal", body: { post_id: id } });

// ---- Photos you share ------------------------------------------------------------------------------

/** Your own photos that haven't faded, newest first. */
export const myMoments = () =>
  ask(`/rest/v1/posts?author_id=eq.${me().id}&or=(expires_at.is.null,expires_at.gt.${new Date().toISOString()})&select=id,author_id,storage_path,caption,created_at,expires_at&order=created_at.desc&limit=100`);

/** Who your photos went to, and who's seen them. Only you can ask this about your own photos. */
export const recipients = (ids) =>
  ids.length ? ask(`/rest/v1/post_recipients?post_id=in.(${ids})&select=post_id,recipient_id`) : [];
export const views = (ids) =>
  ids.length ? ask(`/rest/v1/post_views?post_id=in.(${ids})&select=post_id,viewer_id`) : [];

/** Uploads a photo and shares it with exactly [people]. If any step fails, what was saved is taken back. */
export async function share(jpeg, caption, fadeDays, people) {
  const author_id = me().id;
  const storage_path = `${author_id}/${crypto.randomUUID()}.jpg`;
  let post;
  try {
    await ask(`/storage/v1/object/post-photos/${storage_path}`, { method: "POST", jpeg });
    const expires_at = fadeDays ? new Date(Date.now() + fadeDays * 86_400_000).toISOString() : null;
    [post] = await ask("/rest/v1/posts", { method: "POST", prefer: "return=representation", body: { author_id, storage_path, caption, expires_at } });
    await ask("/rest/v1/post_recipients", { method: "POST", prefer: "return=minimal", body: people.map((recipient_id) => ({ post_id: post.id, recipient_id })) });
  } catch (e) {
    await deleteMoment({ id: post?.id, storage_path }).catch(() => {});
    throw e;
  }
}

/** Deletes one of your photos for everyone. */
export async function deleteMoment({ id, storage_path }) {
  if (id) await ask(`/rest/v1/posts?id=eq.${id}`, { method: "DELETE" });
  await ask(`/storage/v1/object/post-photos/${storage_path}`, { method: "DELETE" }).catch(() => {});
}

// ---- Safety ----------------------------------------------------------------------------------------

export const report = (person, category, reason, postId) =>
  ask("/rest/v1/reports", { method: "POST", prefer: "return=minimal", body: { reported_user_id: person, category, reason, ...(postId && { post_id: postId }) } });

export const block = (person) =>
  ask("/rest/v1/blocks", { method: "POST", prefer: "resolution=ignore-duplicates,return=minimal", body: { blocked_id: person } });

export const unblock = (person) => ask(`/rest/v1/blocks?blocked_id=eq.${person}`, { method: "DELETE" });
export const blocked = () => run("my_blocked");
