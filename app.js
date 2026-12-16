// The page an invite link opens: see who invited you, sign in, then see their photos and reply.
import * as server from "./server.js";
import { GOOGLE, EMAIL, SAFETY_EMAIL } from "./config.js";

/** The version of the rules people agree to. Keep it the same as TERMS_VERSION in the app's Safety.kt. */
const TERMS = 1;

/** The feed goes back this far, then ends, like the app's. */
const FEED_DAYS = 30;

/** The last invite used on this browser, so opening the same link again just brings you back. */
const USED = "regression.used-invite";

const $ = (id) => document.getElementById(id);

/** Makes a piece of the page. Text always goes in as plain text, so nothing a person writes can run as code. */
function el(tag, details = {}, ...inside) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(details)) {
    if (key === "onclick" || key === "onsubmit") node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...inside.filter(Boolean));
  return node;
}

const firstName = (name) => name.trim().split(/\s+/)[0];
const initial = (name) => el("span", { class: "initial", "aria-hidden": "true" }, [...name.trim()][0]?.toUpperCase() ?? "");

/** "3h ago", like the app. */
function ago(date) {
  const hours = (Date.now() - new Date(date)) / 3_600_000;
  if (hours < 1) return "just now";
  if (hours < 24) return `${Math.floor(hours)}h ago`;
  if (hours < 24 * 7) return `${Math.floor(hours / 24)}d ago`;
  return new Date(date).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

// ---- Moving between screens ------------------------------------------------------------------------

/** The invite code in the address, until it's been used, and who it's from once we've asked. */
let code = new URLSearchParams(location.search).get("c") ?? "";
let card = null;
const inviter = () => card?.from_name || "your friend";

function show(screen) {
  $("waiting").hidden = true;
  for (const section of document.querySelectorAll("main > section")) section.hidden = section.id !== screen;
  $("open-account").hidden = screen !== "feed";
  scrollTo(0, 0);
  // Moves screen readers to the new screen too.
  $(screen).querySelector("h1").focus({ preventScroll: true });
}

/** Runs something that fills a whole screen. If it can't, says so and offers to try again. */
async function open(work) {
  $("waiting").hidden = false;
  try {
    await work();
  } catch (e) {
    if (e instanceof server.SignedOut) return signedOut();
    const offline = e instanceof server.Offline;
    $("trouble-title").textContent = offline ? "Can't reach Regression right now." : "Something went wrong on our side.";
    $("trouble-lead").textContent = offline ? "Check your internet connection, then try again." : "It's not you. Give it a minute, then try again.";
    $("try-again").onclick = () => open(work);
    show("trouble");
    if (!offline) console.error(e);
  }
}

/** Runs a button's work, once at a time, and shows what went wrong in [problem]. The work can return its own message. */
async function press(button, problem, work) {
  if (button.ariaBusy === "true") return;
  button.ariaBusy = "true";
  problem.textContent = "";
  try {
    problem.textContent = (await work()) ?? "";
  } catch (e) {
    if (e instanceof server.SignedOut) return signedOut();
    problem.textContent = e instanceof server.Offline ? "No connection. Check your internet and try again." : "That didn't work. Try again in a minute.";
    if (!(e instanceof server.Offline)) console.error(e);
  } finally {
    button.ariaBusy = "false";
  }
}

async function signedOut() {
  for (const box of document.querySelectorAll("dialog[open]")) box.close();
  await server.signOut();
  await open(() => welcome("You've been signed out. Sign in again to keep going."));
}

// ---- Signed out ------------------------------------------------------------------------------------

/** Google won't sign people in inside another app's own browser, like the one Instagram opens links in. */
const INSIDE_AN_APP = /; wv\)|FBA[NV]|Instagram|Line\/|Snapchat|TikTok|musical_ly|MicroMessenger|LinkedInApp/.test(navigator.userAgent);
const USE_YOUR_BROWSER = "Google sign-in doesn't work inside other apps. Open this page in your browser first: tap the menu in the corner, then “Open in browser”.";

/** Who invited you, and the ways to sign in. */
async function welcome(note = GOOGLE && INSIDE_AN_APP ? USE_YOUR_BROWSER : "") {
  card = code ? await server.inviteCard(code) : null;
  let title = "Sign in to Regression";
  let lead = "See what your people have shared with you. New here? It starts with an invite link from a friend.";
  if (card) {
    title = `${card.from_name || "A friend"} wants to share a little of their life with you.`;
    lead = card.has_photo ? "There's a photo waiting for you. Sign in to see it." : `Sign in, and you'll see the photos ${inviter()} shares with you.`;
  } else if (code) {
    lead = "This link was already used or has expired. If you've joined before, sign in and pick up where you left off. If you haven't, ask your friend for a new link.";
  }
  $("welcome-title").textContent = title;
  $("welcome-lead").textContent = lead;
  $("welcome-note").textContent = note;
  $("google").hidden = !GOOGLE;
  $("email-form").hidden = !EMAIL;
  $("or").hidden = !(GOOGLE && EMAIL);
  show("welcome");
}

/** Brings people back to this page, with their invite, after signing in. */
const here = () => location.origin + location.pathname + (code ? `?c=${encodeURIComponent(code)}` : "");

$("google").onclick = () => location.assign(server.googleAddress(here()));

let email = "";

async function sendCode() {
  try {
    await server.sendCode(email, here());
  } catch (e) {
    if (e.code === "email_address_not_authorized") return "Email sign-in isn't ready yet. Use Google for now.";
    if (e.code === "email_address_invalid" || e.code === "validation_failed") return "That email address doesn't look right.";
    if (e.status === 429) return "Too many emails were sent recently. Wait a few minutes, then try again.";
    throw e;
  }
}

$("email-form").onsubmit = (e) => {
  e.preventDefault();
  press(e.submitter, $("email-problem"), async () => {
    email = $("email").value.trim();
    if (!email || !$("email").checkValidity()) return "That email address doesn't look right.";
    const problem = await sendCode();
    if (problem) return problem;
    $("sent-to").textContent = `We sent a code to ${email}. Type it here, or tap the link in the email.`;
    $("code").value = "";
    $("code-problem").textContent = "";
    show("check-email");
  });
};

$("send-again").onclick = (e) => press(e.target, $("code-problem"), async () => (await sendCode()) ?? "Sent. Use the code in the newest email.");
$("other-email").onclick = () => show("welcome");

$("code-form").onsubmit = (e) => {
  e.preventDefault();
  press(e.submitter, $("code-problem"), async () => {
    try {
      await server.useCode(email, $("code").value.replace(/\D/g, ""));
    } catch (e) {
      if (e instanceof server.Refused && e.status < 500) return "That code didn't work. Check it, or send a new one.";
      throw e;
    }
    await open(enter);
  });
};

// ---- Joining ---------------------------------------------------------------------------------------

/** Right after signing in, and on every visit while signed in. */
async function enter() {
  const [profile, offer] = await Promise.all([server.profile(), code ? server.inviteCard(code) : null]);
  card = offer;
  const needsName = !profile.display_name;
  const needsRules = (profile.terms_version ?? 0) < TERMS;
  if (card || needsName || needsRules) return join(needsName, needsRules);
  const old = code && code !== localStorage.getItem(USED);
  forgetInvite();
  return feed(old ? "That invite link has expired, was already used, or is your own. If it was from someone new, ask them for another." : "");
}

function forgetInvite() {
  code = "";
  history.replaceState(null, "", location.pathname);
}

/** Your name, the rules, and saying yes to the person who invited you. Only asks for what's missing. */
function join(needsName, needsRules) {
  $("join-title").textContent = needsName ? `What should ${card ? inviter() : "friends"} call you?` : card ? `Connect with ${inviter()}?` : "Before you go in";
  $("name-part").hidden = !needsName;
  $("rules-part").hidden = !needsRules;
  $("name").value ||= server.me().fullName.slice(0, 60);
  $("join-lead").textContent = card && !needsName ? `You'll be able to share photos with each other. ${card.from_name || "Your friend"} picks what you see.` : "";
  $("join-yes").textContent = [needsRules && "Agree", card ? `connect with ${inviter()}` : "continue"].filter(Boolean).join(" and ").replace(/^./, (c) => c.toUpperCase());
  $("join-no").textContent = needsName || needsRules ? "Not now, sign out" : "Not now";
  $("join-no").onclick = () => open(async () => {
    if (!needsName && !needsRules) { forgetInvite(); return feed(); }
    await server.signOut();
    return welcome();
  });
  $("join-form").onsubmit = (e) => {
    e.preventDefault();
    press(e.submitter, $("join-problem"), async () => {
      const name = $("name").value.trim();
      if (needsName && !name) return "Add your name so your friend knows it's you.";
      if (needsName) await server.saveName(name);
      if (needsRules) await server.acceptTerms(TERMS);
      const note = card ? await connect() : "";
      forgetInvite();
      await open(() => feed(note));
    });
  };
  show("join");
}

async function connect() {
  try {
    await server.acceptInvite(code);
  } catch (e) {
    if (e instanceof server.Refused && e.status < 500) return `That invite was just used or expired. Ask ${inviter()} for a new one.`;
    throw e;
  }
  localStorage.setItem(USED, code);
  return `You're connected with ${inviter()}.`;
}

// ---- Photos from your friends ----------------------------------------------------------------------

let friends = new Map();
let loadedAt = 0;

async function feed(note = "") {
  await loadFeed();
  $("feed-note").textContent = note;
  show("feed");
}

async function loadFeed() {
  const [people, moments] = await Promise.all([server.friends(), server.moments(FEED_DAYS)]);
  const replies = await server.replies(moments.map((m) => m.id));
  friends = new Map(people.map((p) => [p.id, p.display_name || "A friend"]));
  loadedAt = Date.now();
  $("open-account").replaceChildren(initial(server.me().fullName || server.me().email));
  $("seen-note").hidden = !moments.length;
  $("feed-end").hidden = !moments.length;
  $("invite-form").hidden = friends.size > 0;
  $("moments").replaceChildren(...(moments.length
    ? moments.map((m) => moment(m, friends.get(m.author_id) ?? "A friend", replies.filter((r) => r.post_id === m.id)))
    : [el("p", { class: "lead" }, nothingYet())]));
}

function nothingYet() {
  if (!friends.size) return "Regression starts with an invite from a friend. Open their link, or type the code they gave you.";
  const who = friends.size === 1 ? firstName([...friends.values()][0]) : "a friend";
  return `Nothing here yet. When ${who} shares a photo with you, you'll find it here.`;
}

function moment(m, name, replies) {
  const who = firstName(name);
  const thread = el("div", { class: "thread" }, ...replies.map((r) => said(r, who)));
  const box = el("textarea", { rows: "1", maxlength: "1000", placeholder: `Reply to ${who}`, "aria-label": `Reply to ${who}` });
  const fit = () => { box.style.height = "auto"; box.style.height = `${box.scrollHeight + 2}px`; };
  box.oninput = fit;
  const problem = el("p", { class: "problem", role: "alert" });
  const send = (e) => {
    e.preventDefault();
    press(e.submitter, problem, async () => {
      const text = box.value.trim();
      if (!text) return;
      thread.append(said(await server.reply(m, text), who));
      box.value = "";
      fit();
    });
  };
  return el("article", { class: "moment" },
    el("header", {}, initial(name), el("div", {}, el("h2", {}, name), el("time", { datetime: m.created_at }, ago(m.created_at))),
      menu(`More for ${who}'s photo`, ["Report this", () => reportTo(m.author_id, m.id)])),
    photo(m, who),
    m.caption && el("p", { class: "caption" }, m.caption),
    thread,
    el("form", { class: "reply", onsubmit: send }, box, el("button", { class: "quiet", type: "submit" }, "Send")),
    el("p", { class: "small" }, `Only ${who} sees your replies.`),
    problem);
}

const said = (r, who) => el("p", {}, el("b", {}, r.sender_id === server.me().id ? "You" : who), " ", r.body);

/** Loads each photo as it gets close to the screen, and tells the person who shared it once you've really seen it. */
function photo(m, who) {
  const frame = el("div", { class: "photo" });
  const load = async () => {
    frame.replaceChildren();
    try {
      const image = el("img", { alt: `Photo from ${who}`, src: URL.createObjectURL(await server.photo(m.storage_path)) });
      await image.decode();
      URL.revokeObjectURL(image.src);
      // Very tall or wide photos are trimmed a little, like in the app.
      frame.style.aspectRatio = Math.min(1.8, Math.max(0.6, image.naturalWidth / image.naturalHeight));
      frame.append(image);
      whenVisible(frame, { threshold: 0.5 }, () => server.markSeen(m.id).catch(() => {}));
    } catch (e) {
      if (e instanceof server.SignedOut) return signedOut();
      frame.append(el("p", {}, "This photo didn't load."), el("button", { class: "quiet", type: "button", onclick: load }, "Try again"));
    }
  };
  whenVisible(frame, { rootMargin: "800px" }, load);
  return frame;
}

function whenVisible(node, options, then) {
  new IntersectionObserver((seen, watcher) => {
    if (!seen.some((s) => s.isIntersecting)) return;
    watcher.disconnect();
    then();
  }, options).observe(node);
}

/** A small ⋮ button that opens a list of choices. */
function menu(label, ...choices) {
  const box = el("details", { class: "menu" }, el("summary", { "aria-label": label }, "⋮"),
    el("div", {}, ...choices.map(([words, action]) => el("button", { type: "button", onclick: () => { box.open = false; action(); } }, words))));
  return box;
}

document.addEventListener("click", (e) => {
  for (const box of document.querySelectorAll("details.menu[open]")) if (!box.contains(e.target)) box.open = false;
});

// Coming back to the page after a while shows what's new, unless you're in the middle of something.
document.addEventListener("visibilitychange", () => {
  const busy = document.querySelector("dialog[open]") || [...document.querySelectorAll("#feed textarea")].some((box) => box.value);
  if (!document.hidden && !$("feed").hidden && !busy && Date.now() - loadedAt > 60_000) loadFeed().catch(() => {});
});

$("invite-form").onsubmit = (e) => {
  e.preventDefault();
  press(e.submitter, $("invite-problem"), async () => {
    code = $("invite-code").value.trim();
    card = code ? await server.inviteCard(code) : null;
    if (!card) return "That code didn't work. Check it, or ask your friend for a new one.";
    join(false, false);
  });
};

// ---- Your account ----------------------------------------------------------------------------------

for (const button of document.querySelectorAll("[data-close]")) button.onclick = () => button.closest("dialog").close();

$("open-account").onclick = () => {
  $("account-problem").textContent = "";
  fillAccount().catch((e) => e instanceof server.SignedOut && signedOut());
  $("account").showModal();
};

async function fillAccount() {
  const person = (id, name, button) => el("li", {}, initial(name), el("span", {}, name), button);
  $("account-title").textContent = "Your account";
  $("account-email").textContent = server.me().email;
  $("friends-part").hidden = !friends.size;
  $("friends").replaceChildren(...[...friends].map(([id, name]) => person(id, name, menu(`More for ${firstName(name)}`,
    [`Report ${firstName(name)}`, () => reportTo(id)], [`Block ${firstName(name)}`, () => blockThem(id)]))));
  $("safety").hidden = !SAFETY_EMAIL;
  $("safety-email").textContent = SAFETY_EMAIL;
  $("safety-email").href = `mailto:${SAFETY_EMAIL}?subject=Regression%20safety`;
  const blocked = await server.blocked();
  $("blocked-part").hidden = !blocked.length;
  $("blocked").replaceChildren(...blocked.map((b) => person(b.id, b.display_name,
    el("button", { class: "quiet", type: "button", onclick: (e) => press(e.target, $("account-problem"), async () => { await server.unblock(b.id); await fillAccount(); }) }, "Unblock"))));
}

$("sign-out").onclick = (e) => press(e.target, $("account-problem"), async () => {
  await server.signOut();
  $("account").close();
  await open(() => welcome());
});

$("delete-account").onclick = () => sure({
  title: "Delete your account?",
  text: "Your account, your connections and everything you've sent are deleted for good. This can't be undone.",
  yes: "Delete my account", no: "Keep my account",
  action: async () => {
    await server.deleteAccount();
    await server.signOut();
    $("account").close();
    await open(() => welcome("Your account is deleted."));
  },
});

function blockThem(id) {
  const who = firstName(friends.get(id));
  sure({
    title: `Block ${who}?`,
    text: `You'll stop being connected. ${who} won't see anything you share and can't invite you again. They aren't told. You can unblock them from your account later.`,
    yes: "Block", no: "Cancel",
    action: async () => { await server.block(id); await loadFeed(); await fillAccount(); },
  });
}

function sure({ title, text, yes, no, action }) {
  $("sure-title").textContent = title;
  $("sure-text").textContent = text;
  $("sure-problem").textContent = "";
  $("sure-yes").textContent = yes;
  $("sure-no").textContent = no;
  $("sure-yes").onclick = (e) => press(e.target, $("sure-problem"), async () => { await action(); $("sure").close(); });
  $("sure").showModal();
}

/** Report a person, or one of their photos. */
function reportTo(id, postId) {
  const who = firstName(friends.get(id) ?? "this person");
  $("report-form").reset();
  $("report-title").textContent = `Report ${who}`;
  $("report-lead").textContent = `What's going on? ${who} won't know who reported them.`;
  $("also-block-label").textContent = `Also block ${who}`;
  $("report-problem").textContent = $("self-harm-help").textContent = "";
  $("report-form").onsubmit = (e) => {
    e.preventDefault();
    press(e.submitter, $("report-problem"), async () => {
      const reason = $("report-form").elements.category.value;
      if (!reason) return "Pick what's going on first.";
      const words = $("report-form").querySelector(`[value=${reason}]`).parentElement.textContent.trim();
      const details = $("details").value.trim();
      await server.report(id, reason, details ? `${words}: ${details}` : words, postId);
      const block = $("also-block").checked;
      if (block) await server.block(id);
      await loadFeed();
      for (const box of document.querySelectorAll("dialog[open]")) box.close();
      $("feed-note").textContent = `Thanks for telling us. We'll review it within 24 hours.${block ? ` ${who} is blocked.` : ""}`;
      scrollTo(0, 0);
    });
  };
  $("report").showModal();
}

$("report-form").onchange = () => {
  $("self-harm-help").textContent = $("report-form").elements.category.value === "self_harm"
    ? "If someone is in danger right now, call your local emergency number. In the US, you can call or text 988 any time." : "";
};

// ---- Start -----------------------------------------------------------------------------------------

const PROBLEMS = {
  expired: "That link has expired or was already used. Send yourself a new one.",
  failed: "Sign-in didn't finish. Try again.",
};

open(() => {
  const result = server.finishSignIn();
  return server.me() ? enter() : welcome(PROBLEMS[result]);
});
