import { el, showWho } from "./ui.js";
import {
  clearActiveStudent,
  getActiveStudentId,
  getActiveStudentPracticeProfile,
  onStudentLogout,
} from "./students.js";
import { mountBloomBuddy } from "./bloom-buddy.js";
import { renderBloom } from "./mascot.js";

mountBloomBuddy();
onStudentLogout(() => {
  clearActiveStudent({ announce: false });
  window.location.reload();
});
const homeMascot = document.getElementById("home-mascot");
if (homeMascot) homeMascot.append(renderBloom("happy", 112));

async function showActiveLearner() {
  const who = document.getElementById("home-who");
  if (!who || !getActiveStudentId()) return;

  try {
    const student = await getActiveStudentPracticeProfile();
    if (!student) {
      clearActiveStudent();
      return;
    }
    showWho(who, student, "pages/login.html");
  } catch (error) {
    console.error("Could not verify the active student session.", error);
    who.replaceChildren(
      "Could not verify this learner session. ",
      el("a", { href: "pages/login.html?role=student&logout=1", text: "Log out" })
    );
  }
}

showActiveLearner();
