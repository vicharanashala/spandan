# Teacher UX review, 19 December 2026

A walk through the live site (spandan.fun/spandan) as a teacher: dashboard, create room, the live console, generating and launching questions, settings, ending a room, and the results page. Each point says what happens today, a suggested change, and why.

Scope: teacher screens only. The student screens were not checked on the live site.

Test data: two empty test rooms ("UX review test (Claude)" and "UX review test 2 (Claude)") were created and ended during the review. They can be deleted.

## Already better

- The join code is large and has a Copy button.
- The dashboard has one inline "Create New Room" card.
- Help is searchable and covers every screen.
- The results page has CSV download.

## The 10 points

### 1. The control row on the live console is crowded

**Today:** the code, participant count, Paste & Generate, Create Q, the chime bell and Settings all sit in one row, which pushes End Room onto a second line under the Back arrow.

**Suggestion:** one status strip (Live · number of students · questions waiting) and a single "Add a question" button that opens Paste text / Write my own / Generate now. End class sits apart, at the far end.

**Why:** fewer choices during a lecture (Hick's law). The teacher's attention is on the class, not the screen.

Where: `frontend/src/pages/RoomDetailPage.jsx` (header controls, around line 1596).

### 2. One click ends the class for everyone

**Today:** End Room closes the room for all students straight away, with no check. It sits right under the Back arrow, so it is easy to hit by mistake.

**Suggestion:** a short check: "End this class for all 45 students? Students will see their results and can't answer any more. You can't reopen the class." Two buttons, with "Keep teaching" as the default and "End class" next to it.

**Why:** ending can't be undone, so the screen should make a mistake hard (Nielsen: error prevention).

Where: `handleEndRoom` in `frontend/src/pages/RoomDetailPage.jsx`.

### 3. The question review pop-up traps the teacher

**Today:** "Generated Questions Review" has no close button, and Escape does nothing. The only ways out are Launch to Class or Reject. On longer multiple-choice questions both buttons drop below the edge of the pop-up, so the teacher has to scroll to find them. A rejected question can't be brought back.

**Suggestion:**
- Show the questions in a panel beside the lecture, not a pop-up over it.
- Add Close (or Escape) that keeps the questions for later.
- Keep Skip / Edit / Launch to class fixed at the bottom so they are always visible.
- After Skip, show "Undo" for a few seconds.

**Why:** the teacher must stay in control and keep seeing the room while choosing (Nielsen: user control and freedom).

Where: `frontend/src/components/TextQuestionApprovalPopup.jsx`, `frontend/src/components/QuestionApprovalPopup.jsx`.

### 4. Nothing shows how the class did when time runs out

**Today:** when a question's timer ends, the pop-up jumps to the next question. The answers only appear as "0/0 answered" in the Session Questions list further down the page.

**Suggestion:** for a few seconds after time is up, show "Time's up: 38 of 45 answered · 62% correct · most common wrong answer: B", with "Show on projector" and "Next question".

**Why:** this is the moment a teacher can act on, by explaining the wrong answer before moving on.

Where: `frontend/src/components/LiveTimerChip.jsx` and the review pop-ups above.

### 5. Settings are hard to close, use technical words, and repeat on the live screen

**Today:**
- Escape doesn't close Room Settings, and the close (X) button scrolls away with the form.
- Number boxes change on a stray click or scroll.
- "Question Generator: MiniMax / OpenAI (No API Key) / Claude (No API Key) / Gemini (No API Key)" asks the teacher to pick an AI model.
- The same settings list (Provider: minimax, Time/Answer, Points, Segment Time, Questions/Segment, Difficulty) is also printed under the microphone on the live console.

**Suggestion:**
- Replace the list on the live screen with one line: "2 questions every 2 minutes, 30 seconds to answer · Change".
- In the sheet, keep the header and Save button fixed, and let Escape close it.
- Move the provider choice out of the teacher's view (admin, or a default).

**Why:** settings are set once, not read every minute (progressive disclosure), and teachers shouldn't have to know model names.

Where: `frontend/src/components/RoomSettingsModal.jsx`; the "Provider:" block in `frontend/src/pages/RoomDetailPage.jsx` (around line 1925).

### 6. The same thing has different names on different screens

**Today:**
- Create Q says "Single Answer / True/False / Multi Answer".
- Settings and the question badges say "MCQ / TF / MSQ".
- One thing is called "Room", "Session" and "Class" in different places.
- Labels like "Segment Time (t)", "TTA" and "Create Q" use jargon or shorthand.

**Suggestion:** one word list used everywhere, for example: class; question; one correct answer / more than one correct / true or false; time to answer; listening window.

**Why:** consistency, so a teacher learns each idea once (Nielsen: consistency and match with the real world).

Where: `frontend/src/components/CreateQuestionOverlay.jsx`, `QuestionApprovalPopup.jsx`, `RoomSettingsModal.jsx`, `content/help.js`, `content/tours.js`.

### 7. The results page shows numbers before meaning

**Today:** the page opens with a summary ring, eight number tiles, a funnel, a score spread and "Discrimination (point-biserial)". All of this comes before the teacher can see which questions went badly. The Overview / Engagement / Questions buttons only scroll the page.

**Suggestion:** open with "What to go over next class": the two weakest questions, each with % correct and the most picked wrong answer. Then list every question in lecture order. Fold the research detail (timeline, score spread, question quality statistics) into a "More detail" section.

**Why:** answer first. The teacher's question after class is "what do I reteach?".

Where: `frontend/src/pages/RoomResultsPage.jsx`, `frontend/src/components/RoomInsights.jsx`.

### 8. Three tours take over the screen

**Today:** Create Room, the live console and the results page each start their own tour (3, 6 and 5 steps). Each one dims the page and blocks the side menu. On the console, the step-3 highlight box sat beside the microphone, not on it, and one "Next" click had no effect.

**Suggestion:** one short tour, the first time a teacher opens the console. Elsewhere, small hints next to the controls. Keep the full guide in Help, as it is now.

**Why:** help should not get in the way of the task.

Where: `frontend/src/components/Tour.jsx`, `frontend/src/content/tours.js`.

### 9. Several ways to start and find a class, with different results

**Today:**
- There is a create card on the Dashboard and a separate Create Room page.
- Manage Room repeats the Dashboard's "My active rooms" list.
- Creating a room from the Dashboard keeps you on the Dashboard, but creating it from the Create Room page opens the console.

**Suggestion:** one home with:
- a "Start class" card that always opens the console
- a "Live now" card for a class already running
- "Past classes"

That needs two menu items, not four.

**Why:** one obvious path, and the same action should always lead to the same place.

Where: `frontend/src/pages/DashboardPage.jsx`, `CreateRoomPage.jsx`, `ManageRoomPage.jsx`.

### 10. Many colours, none with one meaning

**Today:**
- Paste & Generate is green, Create Q is blue and End Room is red.
- The dashboard and results tiles each use a different accent: blue, green, purple, teal, pink and orange.

**Suggestion:**
- navy for actions
- orange only for "live"
- red only for ending
- green only for "correct"

**Why:** when each colour has one meaning, a teacher can read the screen at a glance.

## Not checked

The student screens: joining, answering, and seeing feedback. They need a separate student login.
