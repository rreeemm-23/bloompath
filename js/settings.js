// Saves and applies accessibility and voice settings.
// Settings live in the browser (localStorage), so they work for guests
// too and need no login.

const STORAGE_KEY = "bloompath.settings";

export const DEFAULTS = {
  size: "normal",    // normal | large | xlarge
  theme: "default",  // default | contrast
  font: "default",   // default | easy
  motion: "normal",  // normal | reduce
  sound: "on",       // on | off (used by speech.js)
  speed: "gentle",   // slow | gentle | normal (used by speech.js)
  voice: "auto",     // "auto" or a browser SpeechSynthesisVoice.voiceURI
};

// Fixed-choice values we accept. Voice URI is validated as a trimmed string.
const ALLOWED = {
  size: ["normal", "large", "xlarge"],
  theme: ["default", "contrast"],
  font: ["default", "easy"],
  motion: ["normal", "reduce"],
  sound: ["on", "off"],
  speed: ["slow", "gentle", "normal"],
};

export function loadSettings() {
  const settings = { ...DEFAULTS };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved && typeof saved === "object") {
      for (const name of Object.keys(ALLOWED)) {
        if (ALLOWED[name].includes(saved[name])) settings[name] = saved[name];
      }
      if (typeof saved.voice === "string" && saved.voice.trim()) {
        settings.voice = saved.voice.trim();
      }
    }
  } catch {
    // Storage blocked or damaged: use the defaults.
  }
  return settings;
}

export function saveSettings(settings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // If saving fails, the settings still apply for this visit.
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("bloompath:settingschange"));
  }
}

// Puts the visual settings onto <html> so the CSS can react to them.
export function applySettings(settings = loadSettings()) {
  const root = document.documentElement;
  root.dataset.size = settings.size;
  root.dataset.theme = settings.theme;
  root.dataset.font = settings.font;
  root.dataset.motion = settings.motion;
}

// Ticks the radio button and select input that matches each saved setting.
function syncInputs(settings) {
  for (const [name, value] of Object.entries(settings)) {
    if (name === "voice") {
      const select = document.getElementById("voice-select");
      if (select) {
        const hasMatch = Array.from(select.options).some((opt) => opt.value === value);
        select.value = hasMatch ? value : "auto";
      }
      continue;
    }
    const input = document.querySelector(`input[name="${name}"][value="${value}"]`);
    if (input) input.checked = true;
  }
}

// Used only by the settings page.
export function initSettingsForm(onUpdate) {
  const form = document.getElementById("settings-form");
  const resetButton = document.getElementById("reset");
  if (!form || !resetButton) return null;

  const settings = loadSettings();
  syncInputs(settings);

  form.addEventListener("change", (event) => {
    const { name, value } = event.target;
    if (name === "voice") {
      settings.voice = typeof value === "string" && value.trim() ? value.trim() : "auto";
    } else if (name in ALLOWED && ALLOWED[name].includes(value)) {
      settings[name] = value;
    } else {
      return;
    }
    saveSettings(settings);
    applySettings(settings);
    if (typeof onUpdate === "function") onUpdate({ ...settings });
  });

  resetButton.addEventListener("click", () => {
    Object.assign(settings, DEFAULTS);
    saveSettings(settings);
    applySettings(settings);
    syncInputs(settings);
    if (typeof onUpdate === "function") onUpdate({ ...settings });
  });

  return {
    getSettings: () => ({ ...settings }),
    resync: () => syncInputs(settings),
  };
}

// Every page applies the saved settings as soon as it loads.
applySettings();
