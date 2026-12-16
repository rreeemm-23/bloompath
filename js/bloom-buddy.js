import { renderBloom } from "./mascot.js";
import { getActiveStudentId, getPracticeToken } from "./students.js";
import { listStudentMessages, sendStudentMessage, subscribeToStudentMessages } from "./reviews.js";
import { requireSupabase } from "./supabase.js";

function makeButton(label, className = "btn secondary") {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = label;
  return button;
}

function createAdultThreadComponent() {
  let adultContext = null;
  let adultSelectedStudentId = "";
  let adultUnsubscribe = null;
  let pickerOpen = false;

  const container = document.createElement("div");
  container.className = "bloom-buddy-side-thread";

  const mascotTrigger = document.createElement("button");
  mascotTrigger.type = "button";
  mascotTrigger.id = "bloom-buddy-character-toggle";
  mascotTrigger.className = "bloom-buddy-character-card";
  mascotTrigger.setAttribute("aria-expanded", "false");

  const avatar = document.createElement("span");
  avatar.className = "bloom-buddy-character-avatar";
  avatar.setAttribute("aria-hidden", "true");
  avatar.append(renderBloom("cheering", 76));

  const speechBubble = document.createElement("span");
  speechBubble.className = "bloom-buddy-character-bubble";
  const title = document.createElement("h2");
  title.id = "bloom-buddy-title";
  title.textContent = "Bloom Buddy";
  const subtitle = document.createElement("p");
  subtitle.textContent = "Tap to pick who to message";
  speechBubble.append(title, subtitle);
  mascotTrigger.append(avatar, speechBubble);

  const studentPickerDrawer = document.createElement("div");
  studentPickerDrawer.className = "bloom-buddy-student-picker";
  studentPickerDrawer.id = "bloom-buddy-student-picker";
  studentPickerDrawer.hidden = true;

  const pickerHeading = document.createElement("p");
  pickerHeading.className = "bloom-buddy-picker-title";
  pickerHeading.textContent = "Pick a learner's thread:";
  const pickerButtons = document.createElement("div");
  pickerButtons.className = "bloom-buddy-picker-buttons";
  studentPickerDrawer.append(pickerHeading, pickerButtons);

  const adultMessagingBox = document.createElement("section");
  adultMessagingBox.className = "bloom-buddy-adult-chat";
  adultMessagingBox.setAttribute("aria-label", "Parent and teacher messages");

  const adultStudentLabel = document.createElement("label");
  adultStudentLabel.htmlFor = "bloom-buddy-student-select";
  adultStudentLabel.textContent = "Learner";
  const adultStudentSelect = document.createElement("select");
  adultStudentSelect.id = "bloom-buddy-student-select";
  adultStudentLabel.append(adultStudentSelect);

  const adultHeaderRow = document.createElement("div");
  adultHeaderRow.className = "bloom-buddy-adult-header";
  const adultRefreshBtn = makeButton("Refresh", "btn secondary bloom-buddy-adult-refresh");
  adultHeaderRow.append(adultStudentLabel, adultRefreshBtn);

  const adultStatus = document.createElement("p");
  adultStatus.className = "bloom-buddy-voice-status";
  adultStatus.setAttribute("role", "status");

  const adultThread = document.createElement("ul");
  adultThread.className = "bloom-buddy-adult-thread";
  adultThread.setAttribute("aria-live", "polite");

  const adultForm = document.createElement("form");
  adultForm.className = "bloom-buddy-adult-form";
  const adultInputLabel = document.createElement("label");
  adultInputLabel.htmlFor = "bloom-buddy-adult-message";
  adultInputLabel.textContent = "Message";
  const adultInput = document.createElement("textarea");
  adultInput.id = "bloom-buddy-adult-message";
  adultInput.rows = 2;
  adultInput.maxLength = 2000;
  adultInput.required = true;
  adultInput.placeholder = "Write a message...";
  const adultSendBtn = makeButton("Send message", "btn bloom-buddy-send");
  adultSendBtn.type = "submit";
  adultForm.append(adultInputLabel, adultInput, adultSendBtn);

  adultMessagingBox.append(adultHeaderRow, adultStatus, adultThread, adultForm);
  container.append(mascotTrigger, studentPickerDrawer, adultMessagingBox);

  function renderPickerButtons(students) {
    pickerButtons.replaceChildren();
    if (!students.length) {
      const emptyNote = document.createElement("p");
      emptyNote.className = "bloom-buddy-adult-empty";
      emptyNote.textContent = "No learners yet.";
      pickerButtons.append(emptyNote);
      return;
    }
    for (const student of students) {
      const pickBtn = makeButton(
        adultContext?.role === "teacher" ? `${student.name}'s parent` : student.name,
        student.id === adultSelectedStudentId ? "btn bloom-buddy-picker-btn is-selected" : "btn secondary bloom-buddy-picker-btn"
      );
      pickBtn.addEventListener("click", () => {
        adultSelectedStudentId = student.id;
        adultStudentSelect.value = student.id;
        renderPickerButtons(students);
        pickerOpen = false;
        studentPickerDrawer.hidden = true;
        mascotTrigger.setAttribute("aria-expanded", "false");
        refreshAdultSubscription();
        void loadAdultThread();
      });
      pickerButtons.append(pickBtn);
    }
  }

  mascotTrigger.addEventListener("click", () => {
    pickerOpen = !pickerOpen;
    studentPickerDrawer.hidden = !pickerOpen;
    mascotTrigger.setAttribute("aria-expanded", String(pickerOpen));
  });

  function renderAdultMessages(messages) {
    adultThread.replaceChildren();
    if (!Array.isArray(messages) || messages.length === 0) {
      const empty = document.createElement("li");
      empty.className = "bloom-buddy-adult-empty";
      empty.textContent = "No messages yet. Start the conversation below.";
      adultThread.append(empty);
      return;
    }
    for (const msg of messages) {
      const item = document.createElement("li");
      item.className = `bloom-buddy-chat-line ${msg.sender_role === adultContext?.role ? "from-learner" : "from-buddy"}`;
      const meta = document.createElement("span");
      meta.className = "bloom-buddy-adult-meta";
      const when = msg.created_at ? new Date(msg.created_at).toLocaleString() : "";
      meta.textContent = `${msg.sender_name_snapshot || msg.sender_role} (${msg.sender_role})${when ? ` • ${when}` : ""}`;
      const body = document.createElement("span");
      body.textContent = msg.body;
      item.append(meta, body);
      adultThread.append(item);
    }
    adultThread.scrollTop = adultThread.scrollHeight;
  }

  async function loadAdultThread() {
    if (!adultSelectedStudentId) {
      adultThread.replaceChildren();
      adultStatus.textContent = "Link or add a learner to start messaging.";
      adultForm.hidden = true;
      return;
    }
    const selectedStudent = adultContext?.students?.find((s) => s.id === adultSelectedStudentId);
    adultForm.hidden = selectedStudent ? !selectedStudent.is_active : false;
    adultStatus.textContent = "Loading messages...";
    try {
      const messages = await listStudentMessages(adultSelectedStudentId);
      renderAdultMessages(messages);
      adultStatus.textContent = selectedStudent?.is_active === false
        ? "Archived learner — previous messages are read-only."
        : adultContext?.role === "teacher"
          ? `Messaging ${selectedStudent?.name || "student"}'s parent`
          : `Messaging ${selectedStudent?.name || "child"}'s teacher`;
    } catch (error) {
      console.error("Bloom Buddy could not load messages.", error);
      adultStatus.textContent = error?.message || "Could not load messages right now.";
    }
  }

  function refreshAdultSubscription() {
    if (adultUnsubscribe) {
      adultUnsubscribe();
      adultUnsubscribe = null;
    }
    if (adultSelectedStudentId) {
      adultUnsubscribe = subscribeToStudentMessages(adultSelectedStudentId, () => {
        void loadAdultThread();
      });
    }
  }

  adultStudentSelect.addEventListener("change", () => {
    adultSelectedStudentId = adultStudentSelect.value;
    if (adultContext?.students) renderPickerButtons(adultContext.students);
    refreshAdultSubscription();
    void loadAdultThread();
  });

  adultRefreshBtn.addEventListener("click", () => {
    void loadAdultThread();
  });

  adultForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = adultInput.value.trim();
    if (!text || !adultSelectedStudentId || adultSendBtn.disabled) return;
    adultSendBtn.disabled = true;
    adultStatus.textContent = "Sending...";
    try {
      await sendStudentMessage({ studentId: adultSelectedStudentId, body: text });
      adultInput.value = "";
      await loadAdultThread();
      window.dispatchEvent(
        new CustomEvent("bloompath:student-messages-updated", {
          detail: { studentId: adultSelectedStudentId },
        })
      );
    } catch (error) {
      console.error("Bloom Buddy could not send message.", error);
      adultStatus.textContent = error?.message || "Could not send message. Please try again.";
    } finally {
      adultSendBtn.disabled = false;
    }
  });

  window.addEventListener("bloompath:adult-context", (event) => {
    const detail = event?.detail || null;
    if (!detail || !Array.isArray(detail.students)) {
      adultContext = null;
      adultMessagingBox.hidden = true;
      studentPickerDrawer.hidden = true;
      return;
    }
    adultContext = detail;
    const students = detail.students;
    adultStudentSelect.replaceChildren();
    for (const student of students) {
      const opt = document.createElement("option");
      opt.value = student.id;
      opt.textContent = student.name;
      adultStudentSelect.append(opt);
    }
    const preferred = detail.selectedStudentId && students.some((s) => s.id === detail.selectedStudentId)
      ? detail.selectedStudentId
      : students[0]?.id || "";
    adultSelectedStudentId = preferred;
    adultStudentSelect.value = preferred;
    adultMessagingBox.hidden = false;
    renderPickerButtons(students);
    subtitle.textContent = detail.role === "teacher"
      ? "Tap me to pick a student's parent"
      : "Tap me to message your teacher";
    refreshAdultSubscription();
    if (preferred || students.length === 0) void loadAdultThread();
  });

  window.addEventListener("bloompath:student-messages-updated", (event) => {
    const updatedId = event?.detail?.studentId;
    if (adultContext && updatedId && updatedId === adultSelectedStudentId) {
      void loadAdultThread();
    }
  });

  return container;
}

export function mountBloomBuddySidePanel(targetElement) {
  if (!targetElement) return null;
  if (targetElement.dataset.buddyMounted === "true") return targetElement.firstElementChild;
  targetElement.dataset.buddyMounted = "true";
  const thread = createAdultThreadComponent();
  targetElement.replaceChildren(thread);
  return thread;
}

export function mountBloomBuddy() {
  if (document.getElementById("bloom-buddy-widget")) return null;

  const studentId = getActiveStudentId();
  const practiceToken = getPracticeToken();
  const studentChatAvailable = Boolean(studentId && practiceToken);
  if (!studentChatAvailable) return null;

  const conversation = [];
  const root = document.createElement("div");
  root.id = "bloom-buddy-widget";
  root.className = "bloom-buddy-widget";

  const panel = document.createElement("section");
  panel.id = "bloom-buddy-panel";
  panel.className = "bloom-buddy-panel";
  panel.setAttribute("aria-labelledby", "bloom-buddy-title");
  panel.hidden = true;

  const panelHeader = document.createElement("div");
  panelHeader.className = "bloom-buddy-header";
  const avatar = document.createElement("span");
  avatar.className = "bloom-buddy-avatar";
  avatar.setAttribute("aria-hidden", "true");
  avatar.append(renderBloom("happy", 44));
  const titleGroup = document.createElement("div");
  const title = document.createElement("h2");
  title.id = "bloom-buddy-title";
  title.textContent = "Bloom Buddy";
  const subtitle = document.createElement("p");
  subtitle.textContent = "Ask a learning question";
  titleGroup.append(title, subtitle);
  const closeButton = makeButton("Close", "bloom-buddy-close");
  closeButton.setAttribute("aria-label", "Close Bloom Buddy chat");
  panelHeader.append(avatar, titleGroup, closeButton);

  const message = document.createElement("p");
  message.className = "bloom-buddy-message";
  message.setAttribute("role", "status");
  message.setAttribute("aria-live", "polite");
  message.setAttribute("aria-atomic", "true");
  message.hidden = true;

  const chatHistory = document.createElement("div");
  chatHistory.className = "bloom-buddy-history";
  chatHistory.setAttribute("role", "log");
  chatHistory.setAttribute("aria-label", "Bloom Buddy conversation");
  chatHistory.setAttribute("aria-live", "polite");
  chatHistory.setAttribute("aria-relevant", "additions");

  const chatForm = document.createElement("form");
  chatForm.className = "bloom-buddy-chat-form";
  const chatLabel = document.createElement("label");
  chatLabel.htmlFor = "bloom-buddy-question";
  chatLabel.textContent = "Ask Bloom Buddy";
  const chatInput = document.createElement("textarea");
  chatInput.id = "bloom-buddy-question";
  chatInput.name = "question";
  chatInput.rows = 2;
  chatInput.maxLength = 500;
  chatInput.required = true;
  chatInput.setAttribute("aria-describedby", "bloom-buddy-privacy-note");
  chatInput.placeholder = "What would you like help with?";
  const privacyNote = document.createElement("p");
  privacyNote.id = "bloom-buddy-privacy-note";
  privacyNote.className = "bloom-buddy-voice-status";
  privacyNote.textContent = "Ask about learning. Don't share private details. Chat isn't saved.";
  const sendQuestion = makeButton("Send question", "btn bloom-buddy-send");
  sendQuestion.type = "submit";
  chatForm.append(chatLabel, chatInput, privacyNote, sendQuestion);

  function addChatLine(role, text) {
    const line = document.createElement("p");
    line.className = `bloom-buddy-chat-line ${role === "user" ? "from-learner" : "from-buddy"}`;
    line.textContent = text;
    chatHistory.append(line);
    while (chatHistory.children.length > 8) chatHistory.firstElementChild.remove();
  }

  chatForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const question = chatInput.value.trim();
    if (!question || sendQuestion.disabled) return;
    conversation.push({ role: "user", content: question });
    addChatLine("user", question);
    chatInput.value = "";
    sendQuestion.disabled = true;
    chatInput.disabled = true;
    message.hidden = false;
    message.textContent = "Bloom Buddy is thinking...";
    try {
      const { data, error } = await requireSupabase().functions.invoke("bloom-buddy", {
        body: {
          studentId,
          practiceToken,
          activityId: new URLSearchParams(window.location.search).get("id") || "find-the-letter",
          messages: conversation.slice(-6),
        },
      });
      if (error) throw error;
      if (typeof data?.message !== "string" || !data.message.trim()) {
        throw new Error(data?.error || "Bloom Buddy did not return a message.");
      }
      conversation.push({ role: "assistant", content: data.message });
      if (conversation.length > 6) conversation.splice(0, conversation.length - 6);
      addChatLine("assistant", data.message);
      message.hidden = true;
    } catch (error) {
      const fallback = typeof error?.context?.body?.error === "string"
        ? error.context.body.error
        : "I can't reach my helper right now. Ask your teacher for help.";
      message.hidden = false;
      message.textContent = fallback;
    } finally {
      sendQuestion.disabled = false;
      chatInput.disabled = false;
      chatInput.focus();
    }
  });

  const toggleButton = makeButton("", "bloom-buddy-toggle btn");
  toggleButton.setAttribute("aria-controls", panel.id);
  toggleButton.setAttribute("aria-expanded", "false");
  toggleButton.setAttribute("aria-label", "Open Bloom Buddy chat");
  const toggleAvatar = document.createElement("span");
  toggleAvatar.setAttribute("aria-hidden", "true");
  toggleAvatar.append(renderBloom("happy", 40));
  const toggleLabel = document.createElement("span");
  toggleLabel.textContent = "Bloom Buddy";
  toggleButton.append(toggleAvatar, toggleLabel);

  function setOpen(open, restoreFocus = false) {
    panel.hidden = !open;
    toggleButton.setAttribute("aria-expanded", String(open));
    toggleButton.setAttribute("aria-label", `${open ? "Close" : "Open"} Bloom Buddy chat`);
    if (open) chatInput.focus();
    else if (restoreFocus) toggleButton.focus();
  }

  toggleButton.addEventListener("click", () => setOpen(panel.hidden));
  closeButton.addEventListener("click", () => setOpen(false, true));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !panel.hidden) setOpen(false, true);
  });

  panel.append(panelHeader, message, chatHistory, chatForm);
  root.append(panel, toggleButton);
  document.body.append(root);
  return root;
}

export function publishBuddyNotifications() {}

export function publishBuddyMessage() {}

export function publishBuddyAdultContext({ role, students, selectedStudentId = "" }) {
  window.dispatchEvent(
    new CustomEvent("bloompath:adult-context", {
      detail: { role, students, selectedStudentId },
    })
  );
}
