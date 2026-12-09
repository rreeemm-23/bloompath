// Student profiles for choosing "who is practising".
//
// Local profiles are convenience-only, not accounts or private data. Their
// active selection is shared across tabs until logout.

const PROFILES_KEY = "bloompath.profiles";
const LEGACY_ACTIVE_KEY = "bloompath.activeProfile";
const ACTIVE_KEY = "bloompath.activeProfile.session";

export const MAX_PROFILES = 8;
export const MAX_NAME_LENGTH = 20;

// Allowed secret objects enforced by Supabase `set_student_secret_object` & `login_student_with_secret`.
export const SECRET_OBJECTS = [
  { id: "apple",     label: "Apple",     emoji: "🍎" },
  { id: "star",      label: "Star",      emoji: "⭐" },
  { id: "butterfly", label: "Butterfly", emoji: "🦋" },
  { id: "sun",       label: "Sun",       emoji: "☀️" },
  { id: "book",      label: "Book",      emoji: "📘" },
  { id: "cat",       label: "Cat",       emoji: "🐱" },
  { id: "ball",      label: "Ball",      emoji: "⚽" },
  { id: "flower",    label: "Flower",    emoji: "🌸" },
  { id: "fish",      label: "Fish",      emoji: "🐠" },
  { id: "tree",      label: "Tree",      emoji: "🌳" },
  { id: "moon",      label: "Moon",      emoji: "🌙" },
  { id: "heart",     label: "Heart",     emoji: "❤️" },
];

export function getSecretObject(id) {
  const key = String(id ?? "").trim().toLowerCase();
  return SECRET_OBJECTS.find((item) => item.id === key) || SECRET_OBJECTS[0];
}

// Pictures a student can pick (drawn by ui.js — cartoon animals + colourful shapes)
export const AVATARS = [
  { id: "sunny-owl",       label: "Sunny owl",       type: "animal", animal: "owl" },
  { id: "happy-bunny",     label: "Happy bunny",     type: "animal", animal: "bunny" },
  { id: "gentle-bear",     label: "Gentle bear",     type: "animal", animal: "bear" },
  { id: "curious-fox",     label: "Curious fox",     type: "animal", animal: "fox" },
  { id: "mint-cat",        label: "Mint kitty",      type: "animal", animal: "cat" },
  { id: "little-frog",     label: "Little frog",     type: "animal", animal: "frog" },
  { id: "blue-circle",     label: "Blue circle",     type: "shape",  shape: "circle",   color: "blue" },
  { id: "green-triangle",  label: "Green triangle",  type: "shape",  shape: "triangle", color: "green" },
  { id: "yellow-star",     label: "Yellow star",     type: "shape",  shape: "star",     color: "yellow" },
  { id: "red-heart",       label: "Red heart",       type: "shape",  shape: "heart",    color: "red" },
  { id: "purple-diamond",  label: "Purple diamond",  type: "shape",  shape: "diamond",  color: "purple" },
  { id: "orange-square",   label: "Orange square",   type: "shape",  shape: "square",   color: "orange" },
];

export function getAvatar(id) {
  return AVATARS.find((avatar) => avatar.id === id) || AVATARS[0];
}

export function getAvatarVisualSpec(id) {
  const avatar = getAvatar(id);
  if (avatar.type === "animal") return { type: "animal", animal: avatar.animal };
  return { type: "shape", shape: avatar.shape, color: avatar.color };
}

function makeId() {
  return "p-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function readProfileState() {
  try {
    const stored = localStorage.getItem(PROFILES_KEY);
    if (stored === null) return { profiles: [], ok: true };

    const data = JSON.parse(stored);
    if (!Array.isArray(data)) return { profiles: [], ok: false };
    return {
      profiles: data.filter(
        (p) => p && typeof p.id === "string" && typeof p.name === "string" && p.id !== "guest"
      ),
      ok: true,
    };
  } catch {
    return { profiles: [], ok: false };
  }
}

function readProfiles() {
  return readProfileState().profiles;
}

function writeProfiles(list) {
  try {
    localStorage.setItem(PROFILES_KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

export function getProfiles() {
  return readProfiles();
}

function readActiveId() {
  try {
    let activeId = localStorage.getItem(ACTIVE_KEY);
    if (activeId === null) {
      activeId = sessionStorage.getItem(ACTIVE_KEY) || localStorage.getItem(LEGACY_ACTIVE_KEY);
      if (activeId !== null) {
        if (activeId !== "guest" && readProfiles().some((profile) => profile.id === activeId)) {
          localStorage.setItem(ACTIVE_KEY, activeId);
        }
        sessionStorage.removeItem(ACTIVE_KEY);
        localStorage.removeItem(LEGACY_ACTIVE_KEY);
      }
    }
    if (activeId && activeId !== "guest" && readProfiles().some((profile) => profile.id === activeId)) {
      return activeId;
    }
    if (activeId !== null) localStorage.removeItem(ACTIVE_KEY);
    return null;
  } catch {
    return null;
  }
}

export function hasActiveProfileSession() {
  const activeId = readActiveId();
  return Boolean(activeId) && readProfiles().some((profile) => profile.id === activeId);
}

export function clearActiveProfileSession() {
  try {
    localStorage.removeItem(ACTIVE_KEY);
    localStorage.removeItem(LEGACY_ACTIVE_KEY);
    sessionStorage.removeItem(ACTIVE_KEY);
    return true;
  } catch {
    return false;
  }
}

// Returns { profile } on success or { error } with a friendly message.
export function addProfile(rawName, avatarId) {
  const name = String(rawName ?? "").replace(/\s+/g, " ").trim();
  if (!name) return { error: "Please type a nickname or first name." };
  if (name.length > MAX_NAME_LENGTH) return { error: `Please use ${MAX_NAME_LENGTH} letters or fewer.` };

  const stored = readProfileState();
  if (!stored.ok) {
    return { error: "We could not read the saved profiles. Please try again; your saved data was not changed." };
  }
  const profiles = stored.profiles;
  if (profiles.length >= MAX_PROFILES) {
    return { error: `You can add up to ${MAX_PROFILES} profiles on this device.` };
  }
  if (profiles.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
    return { error: "That name is already used. Please choose another." };
  }

  const profile = {
    id: makeId(),
    name,
    avatar: getAvatar(avatarId).id,
    createdAt: new Date().toISOString(),
  };

  if (!writeProfiles([...profiles, profile])) {
    return { error: "This browser would not let us save the profile. Private browsing can cause this." };
  }
  return { profile };
}

export function removeProfile(id) {
  const stored = readProfileState();
  if (!stored.ok || typeof id !== "string") return false;

  const profiles = stored.profiles;
  const remaining = profiles.filter((profile) => profile.id !== id);
  if (remaining.length === profiles.length) return false;

  const activeId = readActiveId();
  if (activeId === id) return false;

  if (!writeProfiles(remaining)) return false;
  return true;
}

export function getActiveProfile() {
  const id = readActiveId();
  if (!id) return null;
  return readProfiles().find((p) => p.id === id) || null;
}

export function setActiveProfile(id) {
  if (typeof id !== "string" || id === "guest") return false;
  const stored = readProfileState();
  if (!stored.ok || !stored.profiles.some((profile) => profile.id === id)) return false;

  try {
    const activeId = readActiveId();
    if (activeId && activeId !== id) return false;
    localStorage.setItem(ACTIVE_KEY, id);
    localStorage.removeItem(LEGACY_ACTIVE_KEY);
    return true;
  } catch {
    return false;
  }
}

export function clearAllProfiles() {
  if (readActiveId()) return false;

  let profilesValue;
  let legacyActiveValue;
  let activeValue;
  let sessionActiveValue;
  try {
    profilesValue = localStorage.getItem(PROFILES_KEY);
    legacyActiveValue = localStorage.getItem(LEGACY_ACTIVE_KEY);
    activeValue = localStorage.getItem(ACTIVE_KEY);
    sessionActiveValue = sessionStorage.getItem(ACTIVE_KEY);
  } catch {
    return false;
  }

  let profilesRemoved = false;
  let legacyActiveRemoved = false;
  let activeRemoved = false;
  try {
    localStorage.removeItem(PROFILES_KEY);
    profilesRemoved = true;
    localStorage.removeItem(LEGACY_ACTIVE_KEY);
    legacyActiveRemoved = true;
    localStorage.removeItem(ACTIVE_KEY);
    activeRemoved = true;
    sessionStorage.removeItem(ACTIVE_KEY);
    return true;
  } catch (error) {
    let restored = true;
    if (profilesRemoved) {
      try {
        if (profilesValue === null) localStorage.removeItem(PROFILES_KEY);
        else localStorage.setItem(PROFILES_KEY, profilesValue);
      } catch {
        restored = false;
      }
    }
    if (legacyActiveRemoved) {
      try {
        if (legacyActiveValue === null) localStorage.removeItem(LEGACY_ACTIVE_KEY);
        else localStorage.setItem(LEGACY_ACTIVE_KEY, legacyActiveValue);
      } catch {
        restored = false;
      }
    }
    if (activeRemoved) {
      try {
        if (activeValue === null) localStorage.removeItem(ACTIVE_KEY);
        else localStorage.setItem(ACTIVE_KEY, activeValue);
        if (sessionActiveValue === null) sessionStorage.removeItem(ACTIVE_KEY);
        else sessionStorage.setItem(ACTIVE_KEY, sessionActiveValue);
      } catch {
        restored = false;
      }
    }
    if (!restored) console.error("Could not restore all profile data after cleanup failed.", error);
    return false;
  }
}