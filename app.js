// The page an invite link opens: see who invited you, sign in, then see their photos and reply.
import * as server from "./server.js";
import { GOOGLE, EMAIL, SAFETY_EMAIL } from "./config.js";

/** The version of the rules people agree to. Keep it the same as TERMS_VERSION in the app's Safety.kt. */
const TERMS = 1;

/** The feed goes back this far, then ends, like the app's. */
const FEED_DAYS = 30;

/** The last invite used on this browser, so opening the same link again just brings you back. */
const USED = "regression.used-invite";

/** Who you shared with last time, and whether the Home Screen tip was dismissed. Both stay on this browser. */
const LAST_AUDIENCE = "regression.last-audience";
const TIP_SEEN = "regression.home-tip-seen";

/** iPads say they're Macs, but no Mac has a touch screen. */
const ON_IPHONE = /iPhone|iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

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
  const [people, moments, shared] = await Promise.all([server.friends(), server.moments(FEED_DAYS), server.myMoments()]);
  const ids = shared.map((m) => m.id);
  const [replies, answers, sentTo, seenBy] = await Promise.all([
    server.replies(moments.map((m) => m.id)), server.replies(ids), server.recipients(ids), server.views(ids)]);
  friends = new Map(people.map((p) => [p.id, p.display_name || "A friend"]));
  loadedAt = Date.now();
  $("open-account").replaceChildren(initial(server.me().fullName || server.me().email));
  $("seen-note").hidden = !moments.length;
  $("feed-end").hidden = !moments.length;
  $("invite-form").hidden = friends.size > 0;
  $("with-friends").hidden = !friends.size && !shared.length;
  $("share-photo").hidden = !friends.size;
  $("home-tip").hidden = !ON_IPHONE || navigator.standalone === true || !!localStorage.getItem(TIP_SEEN);
  $("moments").replaceChildren(...(moments.length
    ? moments.map((m) => moment(m, friends.get(m.author_id) ?? "A friend", replies.filter((r) => r.post_id === m.id)))
    : [el("p", { class: "lead" }, nothingYet())]));
  const about = (rows, m) => rows.filter((r) => r.post_id === m.id);
  $("mine").replaceChildren(...(shared.length
    ? shared.map((m) => myMoment(m, about(sentTo, m).map((r) => r.recipient_id), about(seenBy, m).map((r) => r.viewer_id), about(answers, m)))
    : [el("p", { class: "lead" }, "Nothing shared yet.")]));
  if ($("with-friends").hidden) showTab("from-friends");
}

/** Switches between friends' photos and your own. */
function showTab(id) {
  for (const [button, panel] of [["show-friends", "from-friends"], ["show-mine", "mine"]]) {
    $(panel).hidden = panel !== id;
    $(button).ariaPressed = String(panel === id);
  }
}
$("show-friends").onclick = () => showTab("from-friends");
$("show-mine").onclick = () => showTab("mine");

$("home-tip-done").onclick = () => { localStorage.setItem(TIP_SEEN, "yes"); $("home-tip").hidden = true; };

function nothingYet() {
  if (!friends.size) return "Regression starts with an invite from a friend. Open their link, or type the code they gave you.";
  const who = friends.size === 1 ? firstName([...friends.values()][0]) : "a friend";
  return `Nothing here yet. When ${who} shares a photo with you, you'll find it here.`;
}

function moment(m, name, replies) {
  const who = firstName(name);
  return el("article", { class: "moment" },
    el("header", {}, initial(name), el("div", {}, el("h2", {}, name), el("time", { datetime: m.created_at }, ago(m.created_at))),
      menu(`More for ${who}'s photo`, ["Report this", () => reportTo(m.author_id, m.id)])),
    photo(m, `Photo from ${who}`, () => server.markSeen(m.id).catch(() => {})),
    m.caption && el("p", { class: "caption" }, m.caption),
    conversation(m, m.author_id, who, replies));
}

/** One of your own photos: who it went to, who's seen it, and a separate private conversation with each person who replied. */
function myMoment(m, sentTo, seenBy, answers) {
  const names = (ids) => ids.map((id) => firstName(friends.get(id) ?? "A friend"));
  const people = [...new Set(answers.map((r) => (r.sender_id === m.author_id ? r.recipient_id : r.sender_id)))];
  return el("article", { class: "moment" },
    el("header", {}, el("div", {}, el("h2", {}, sentTo.length ? `Shared with ${list(names(sentTo))}` : "Only you"),
      el("time", { datetime: m.created_at }, [ago(m.created_at), fades(m)].filter(Boolean).join(" · "))),
      menu("More for your photo", ["Delete this", () => deleteMine(m)])),
    photo(m, "Photo you shared"),
    m.caption && el("p", { class: "caption" }, m.caption),
    seenBy.length > 0 && el("p", { class: "small" }, `Seen by ${list(names(seenBy))}`),
    ...people.map((id) => conversation(m, id, firstName(friends.get(id) ?? "A friend"),
      answers.filter((r) => r.sender_id === id || r.recipient_id === id), friends.has(id))));
}

/** "Mom, Alex and Sam". */
const list = (names) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** "Fades in 3 days", or nothing for a photo that stays. */
function fades(m) {
  if (!m.expires_at) return "";
  const hours = Math.round((new Date(m.expires_at) - Date.now()) / 3_600_000);
  if (hours < 1) return "Fades within the hour";
  const [n, unit] = hours < 24 ? [hours, "hour"] : [Math.round(hours / 24), "day"];
  return `Fades in ${n} ${unit}${n === 1 ? "" : "s"}`;
}

function deleteMine(m) {
  sure({
    title: "Delete this photo?",
    text: "It's removed for everyone you shared it with. This can't be undone.",
    yes: "Delete", no: "Keep it",
    action: async () => { await server.deleteMoment(m); await loadFeed(); },
  });
}

/** What you and one person have said about a photo, and a box to say more. */
function conversation(m, id, who, replies, canReply = true) {
  const thread = el("div", { class: "thread" }, ...replies.map((r) => said(r, who)));
  if (!canReply) return thread;
  const box = el("textarea", { rows: "1", maxlength: "1000", placeholder: `Reply to ${who}`, "aria-label": `Reply to ${who}` });
  const fit = () => { box.style.height = "auto"; box.style.height = `${box.scrollHeight + 2}px`; };
  box.oninput = fit;
  const problem = el("p", { class: "problem", role: "alert" });
  const send = (e) => {
    e.preventDefault();
    press(e.submitter, problem, async () => {
      const text = box.value.trim();
      if (!text) return;
      thread.append(said(await server.reply(m, id, text), who));
      box.value = "";
      fit();
    });
  };
  return el("div", { class: "talk" }, thread,
    el("form", { class: "reply", onsubmit: send }, box, el("button", { class: "quiet", type: "submit" }, "Send")),
    el("p", { class: "small" }, `Only ${who} sees your replies.`),
    problem);
}

const said = (r, who) => el("p", {}, el("b", {}, r.sender_id === server.me().id ? "You" : who), " ", r.body);

/** Loads each photo as it gets close to the screen, and runs [onSeen] once you've really seen it. */
function photo(m, alt, onSeen) {
  const frame = el("div", { class: "photo" });
  const load = async () => {
    frame.replaceChildren();
    try {
      const image = el("img", { alt, src: URL.createObjectURL(await server.photo(m.storage_path)) });
      await image.decode();
      URL.revokeObjectURL(image.src);
      // Very tall or wide photos are trimmed a little, like in the app.
      frame.style.aspectRatio = Math.min(1.8, Math.max(0.6, image.naturalWidth / image.naturalHeight));
      frame.append(image);
      if (onSeen) whenVisible(frame, { threshold: 0.5 }, onSeen);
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

// ---- Sharing a photo -------------------------------------------------------------------------------

/** The photo being shared, already made smaller. */
let picked = null;

$("share-photo").onclick = () => $("photo-file").click();

$("photo-file").onchange = () => {
  const [file] = $("photo-file").files;
  $("photo-file").value = ""; // so picking the same photo again still counts
  if (file) press($("share-photo"), $("photo-problem"), async () => {
    try {
      picked = await shrink(file);
    } catch {
      return "That photo couldn't be opened. Try a different one.";
    }
    startSharing();
  });
};

/** Makes a photo a sensible size. Redrawing it also drops where it was taken and the camera's details. */
async function shrink(file) {
  const image = new Image();
  image.src = URL.createObjectURL(file);
  try {
    await image.decode();
    const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = el("canvas");
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    const jpeg = await new Promise((done) => canvas.toBlob(done, "image/jpeg", 0.85));
    if (!jpeg) throw new Error("The photo couldn't be redrawn");
    return jpeg;
  } finally {
    URL.revokeObjectURL(image.src);
  }
}

function startSharing() {
  $("share-form").reset();
  $("share-problem").textContent = "";
  $("share-preview").src = URL.createObjectURL(picked);
  // Starts with whoever you shared with last. With one friend, that's who it's for.
  const last = (localStorage.getItem(LAST_AUDIENCE) ?? "").split(",");
  $("audience").replaceChildren(...[...friends].map(([id, name]) => {
    const box = el("input", { type: "checkbox", value: id });
    box.checked = friends.size === 1 || last.includes(id);
    return el("label", { class: "pick" }, box, el("span", {}, name));
  }));
  $("share").showModal();
}

$("share").onclose = () => {
  URL.revokeObjectURL($("share-preview").src);
  $("share-preview").removeAttribute("src");
  picked = null;
};

$("share-form").onsubmit = (e) => {
  e.preventDefault();
  press(e.submitter, $("share-problem"), async () => {
    const people = [...$("audience").querySelectorAll("input:checked")].map((box) => box.value);
    if (!people.length) return "Pick at least one person to share with.";
    await server.share(picked, $("caption").value.trim(), Number($("fade").value), people);
    localStorage.setItem(LAST_AUDIENCE, people.join(","));
    $("share").close();
    $("feed-note").textContent = `Shared with ${list(people.map((id) => firstName(friends.get(id))))}.`;
    showTab("mine");
    scrollTo(0, 0);
    // The photo is already shared, so trouble refreshing the page mustn't look like it failed.
    await loadFeed().catch((e) => { if (e instanceof server.SignedOut) throw e; });
  });
};

// ---- Inviting someone ------------------------------------------------------------------------------

let link = "";

/** Makes the link first and sends it on a second tap, because iPhones only open the share sheet right after a tap. */
async function makeInvite() {
  link = await server.createInvite();
  $("invite-link").textContent = link;
  $("invite-note").textContent = "";
  $("send-invite").hidden = !navigator.share;
  $("invite").showModal();
}
$("invite-first").onclick = (e) => press(e.target, $("invite-problem"), makeInvite);
$("invite-more").onclick = (e) => press(e.target, $("account-problem"), makeInvite);

$("send-invite").onclick = () =>
  navigator.share({ text: `I'm using Regression to keep up with friends, without the endless scrolling. Tap to connect with me: ${link}` })
    .catch((e) => { if (e.name !== "AbortError") $("invite-note").textContent = "That didn't open. Copy the link instead."; });

$("copy-invite").onclick = () => navigator.clipboard.writeText(link).then(
  () => { $("invite-note").textContent = "Copied. Paste it into a text."; },
  () => { $("invite-note").textContent = "That didn't copy. Press and hold the link to copy it."; });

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
