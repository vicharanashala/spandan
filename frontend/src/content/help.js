// Single source of truth for in-app help. Rendered by the ⓘ help popup (components/HelpModal.jsx),
// which replaced the old sidebar "Manual" page. Content follows the Spandan User Manual v1.0 (Sep 2026)
// plus everything added since (Make questions every 1–15 min, anonymity percentage, chimes, tours).
//
// Each section: { id, role: 'teacher' | 'student' | 'both', icon, title, ordered?, adminOnly?,
//                 routes: [RegExp] (pathnames this section is the best match for), body: [string] }

import { CircleCheck, CircleHelp, Clapperboard, ClipboardPaste, Hand, History as HistoryIcon, KeyRound, LayoutDashboard, Library, Link as LinkIcon, Maximize, Mic, PenLine, Plus, Rocket, Settings as SettingsIcon, ShieldCheck, SlidersHorizontal, TrendingUp, Trophy, User as UserIcon, UserPlus } from 'lucide-react'

const T = 'teacher', S = 'student', B = 'both', G = 'guest'  // G = signed-out landing page

export const HELP_SECTIONS = [
  // ───────────────────────────── Landing page (signed out) ─────────────────────────────
  {
    id: 'guest-welcome', role: G, icon: Hand, title: 'What is Spandan?',
    routes: [/^\/?$/],
    body: [
      'Spandan is a live classroom polling platform. As a teacher lectures, it transcribes the lecture, turns each segment into poll questions, and sends the ones the teacher approves to every student\'s screen. Students answer against a timer and climb a live leaderboard.',
      'Teachers sign in to run rooms and see analytics. Students join a room with a short code and answer questions.',
      'Everything runs in the browser. Google Chrome (or Microsoft Edge) is recommended; Video mode depends on it.',
    ],
  },
  {
    id: 'guest-register', role: G, icon: UserPlus, title: 'Create an account', ordered: true,
    routes: [],
    body: [
      'On the Create Account card fill in your Full Name, Email Address and a Password (at least 8 characters with an upper-case letter, a lower-case letter, a digit and a symbol), then confirm the password.',
      'Under "Want to…" choose your role: Learn if you will join rooms as a student, or Teach if you will run them.',
      'Click Create Account. A verification code is emailed to you; enter it on the next screen (you can request a new one after 60 seconds). Your account is created and you are signed in.',
      'Teach role: your account also needs admin approval before you can sign in and create rooms. Until an admin approves it, teacher features stay locked. The Learn role is active immediately.',
      'Prefer one click? Continue with Google creates the account from your Google identity (Teach accounts still need approval).',
    ],
  },
  {
    id: 'guest-signin', role: G, icon: KeyRound, title: 'Sign in',
    routes: [],
    body: [
      'Already registered? Click Sign in, enter your email and password, and you land on your dashboard (teachers) or your join screen (students).',
      'Continue with Google signs you in with your Google account if it was used to register.',
      'Forgot Password? sends a reset link to your email.',
      'Use the Dark / Light button top-right to switch theme. Once signed in, the ⓘ button in every page header opens the full guide for that page, and each page has a short guided tour on first visit.',
    ],
  },

  // ───────────────────────────── Teacher ─────────────────────────────
  {
    id: 'getting-started', role: T, icon: Rocket, title: 'Getting started',
    routes: [],
    body: [
      'Spandan listens to your lecture, transcribes it in real time, and turns each segment into poll questions. You approve them with one click, they appear on every student\'s screen, students answer against a timer, and a live leaderboard and end-of-room analytics follow.',
      'The same flow works from your microphone (Normal mode), a YouTube video or live stream (Video mode), a meeting open in another tab (Meeting mode), text you paste (Paste & Generate), or a question you type yourself (Create Q).',
      'Teacher accounts need admin approval before they can sign in; the Learn role is active immediately. You can sign in with email and password or with Google. Use the Dark / Light button top-right to switch theme.',
      'Use Google Chrome (or Microsoft Edge) — Video and Meeting mode depend on it. Nothing to install: everything runs in the browser.',
      'Help is always one click away: the ⓘ button in the header opens this guide on the section for the page you are on, with search. Press ? on your keyboard to open it too. Every page has a short guided tour that runs on your first visit; replay it any time with "Take this page\'s tour" at the top of this popup.',
    ],
  },
  {
    id: 'dashboard', role: T, icon: LayoutDashboard, title: 'The teacher dashboard',
    routes: [/^\/teacher\/?$/, /^\/teacher\/manage-room\/?$/],
    body: [
      'After signing in you land on the dashboard. Four cards summarise your activity: Total Rooms, Active Rooms, Total Polls and Total Responses.',
      'Create New Room is right below the cards (name + Normal / Video / Meeting). My Active Rooms lists each open room with its join code and question count; Manage → jumps straight back into its live console.',
      'Sidebar: Dashboard (home), Create Room, Manage Room (open and administer active rooms), Room History (ended rooms, results, CSV export). Admins also see Approvals.',
    ],
  },
  {
    id: 'creating-a-room', role: T, icon: Plus, title: 'Creating a room',
    routes: [/^\/teacher\/create-room\/?$/],
    body: [
      'A room is one live class that students join. Create one from the dashboard panel or the Create Room page.',
      'Type a Name (your lecture topic works well) and choose the content source: Normal — live mic + transcript, Video — a YouTube video or live link (paste the URL; you can change it later with "Edit link"), or Meeting — run Spandan beside a Webex, Meet or Zoom meeting open in another tab.',
      'Click Create Room. Spandan generates a unique six-letter join Code and opens the live console. Share the code with students — that is how they join.',
      'Video mode needs Google Chrome or Microsoft Edge to capture the video\'s audio. Open Spandan in one of those before starting a video room.',
      'Meeting mode is for a moderator running the room while someone else speaks in the meeting. In the console click Share meeting tab, pick the meeting\'s tab and keep "Also share tab audio" on. Spandan hears only the meeting; your own voice is added only while "Include my mic" is on (use headphones then, and note that muting in the meeting does not mute Spandan). Desktop meeting apps cannot be captured, only a meeting in a browser tab.',
    ],
  },
  {
    id: 'live-console', role: T, icon: SlidersHorizontal, title: 'The live room console',
    routes: [/^\/teacher\/room\/[^/]+\/?$/],
    body: [
      'This is your control panel while a room is live. Top row: the room Code with Copy, the live Participants count, then Paste & Generate, Create Q, the bell (chimes on/off for the whole class: when you turn it off, no student hears a chime either), Settings and End Room.',
      'Below: the green microphone (Start Recording) in Normal mode, the embedded video with "Share this tab\'s audio" in Video mode, or Share meeting tab with Pause listening, Stop sharing and Include my mic in Meeting mode; the Current Segment Transcription panel with Generate Q; Questions in this room (everything asked so far); and the live Leaderboard.',
      'The line under the microphone sums up your settings in plain words, for example "2 questions every 2 minutes, 30 seconds to answer", with difficulty, points and the question generator below it. Change opens Settings.',
      'Adjust Settings before you start recording. End Room closes the room for everyone and compiles the results.',
    ],
  },
  {
    id: 'room-settings', role: T, icon: SettingsIcon, title: 'Room settings (the "Settings" button)',
    routes: [],
    body: [
      'Session Mode (at the top). Review mode (default): at the end of each segment capture pauses and its questions open for review. Question Bank: capture keeps running and each segment\'s questions are saved to the Question Bank, to launch whenever you choose. It can be changed only while capture is stopped.',
      'Make questions every — how often Spandan makes questions from what you said (any whole number of minutes from 1 to 15; default 2). A shorter time = more frequent polls.',
      'Questions / Segment — how many questions to generate each segment (1 to 10; default 2).',
      'Difficulty Level — easy, medium, or hard (default medium).',
      'Question Type Mix — the percentage split across MCQ (one correct answer), True/False, and MSQ (multiple correct answers); applied when generating 4+ questions. The three must add up to 100% (default: 100% True/False).',
      'Time to answer — seconds students get per poll (1 to 300; default 30).',
      'Points per Question — maximum points for a correct answer (1 to 500; default 100). How they split between being right and answering fast is set under Scoring.',
      'Question Generator — the AI engine used to write questions (a default is preselected). Select two to use both at once and get questions faster.',
      'Anonymous Leaderboard (Settings → Advanced settings) — hide student names on the public board. With it on, "Anonymity Percentage (Bottom n%)" (default 20) sets the share of lowest scorers whose real names YOU still see; "Show bottom names to students" shows that same slice by name to students too; "Show each student their own position" lets every student see their own row (name and rank, highlighted) while everyone else stays anonymous.',
      'Scoring (Settings → Advanced settings) — how a question\'s points split between Correctness (50 to 100%) and Speed (0 to 50%): type any whole number (the arrows step by 5) and the other field fills in so they always add up to 100% (default 80% / 20%). A correct answer earns the correctness share plus up to the speed share for answering fast; a wrong answer earns 0. A change applies to answers from then on; points already earned stay as they are.',
      'Click Save Settings. These defaults apply to auto-generated, pasted-text and manually created questions alike. You can reopen Settings any time; changes apply to questions generated after that.',
    ],
  },
  {
    id: 'normal-mode', role: T, icon: Mic, title: 'Normal mode: recording & transcription', ordered: true,
    routes: [],
    body: [
      'Click the green microphone to Start Recording and allow microphone access if prompted. The button turns into a red Listening… indicator with a LIVE badge and the segment timer starts counting down.',
      'As you speak, your words stream into Current Segment Transcription in real time.',
      'Click the red button to pause, for example to take a question from the class. The transcript and the segment timer are kept; click the microphone again (Resume Recording) to continue the same segment. In Question Bank mode, stopping sends what was said so far to the Question Bank instead.',
      'Where your device can keep up (Chrome or Edge on most recent laptops), the speech is transcribed on the device itself; the first time, the speech model (about 150 MB) downloads in the background while the server transcribes. Otherwise the server does it. The small line under the controls says which one is in use, in every mode.',
      'When the segment timer ends, Spandan automatically generates questions from that segment using your Settings (count, difficulty, type mix). Press Generate Q to do it on demand for the current segment.',
      'Speak clearly and let a full segment run before generating — the more coherent the transcript, the better the questions.',
    ],
  },
  {
    id: 'video-mode', role: T, icon: Clapperboard, title: 'Video mode (YouTube / live stream)', ordered: true,
    routes: [],
    body: [
      'Create the room in Video mode and paste a YouTube video or live-stream link — or change it later with "Edit link" on the console.',
      'Click "Share this tab\'s audio" and, when the browser asks, share THIS tab and keep "Share tab audio" ticked — otherwise there is no audio to transcribe. The prompt appears once per room.',
      'Play the video. Spandan transcribes the spoken audio and generates questions from it, segment by segment, exactly like a spoken lecture.',
      'The video pauses automatically on every student\'s screen while your approval popup is open and resumes afterwards (live streams jump back to the live edge). Requires Google Chrome or Microsoft Edge.',
    ],
  },
  {
    id: 'question-bank', role: T, icon: Library, title: 'Question Bank mode', ordered: true,
    routes: [],
    body: [
      'In Settings, set Session Mode to Question Bank. Recording or the video then never pauses at the end of a segment.',
      'After each segment its questions are made in the background and saved. The Question Bank button shows how many are waiting. There is no chime when they arrive.',
      'Open the Question Bank when the speaker reaches a natural pause. It lists every question of the room, latest segment first, with that segment\'s transcript. In Video mode the video stays paused for everyone while it is open.',
      'Press Ring class just before you launch: every student hears the chime (once every 10 seconds at most; not while the class chime is off). Ring class is also in the Paste & Generate and Create Q windows in this mode, and it is the only chime: nothing chimes on its own.',
      'Generate Q is off in this mode, because every segment\'s questions already go to the bank. Paste & Generate and Create Q work as usual.',
      'Edit, Reject or Launch each question, one at a time (a new launch replaces the question students are answering). Launched and rejected questions stay in the list, marked, and cannot be launched again.',
      'Close the Question Bank when you are done. The video resumes and the leaderboard updates once the running poll has ended. If you stop recording partway through a segment, that part is sent to the bank too. Questions never launched are marked Not used when the room ends.',
    ],
  },
  {
    id: 'co-hosts', role: T, icon: UserPlus, title: 'Co-hosts: running a room together', ordered: true,
    routes: [/^\/teacher\/cohost\//],
    body: [
      'In a live room, click Co-hosts in the console\'s top row. Share the co-host link or the 8-character code, or type a teacher\'s email to send them a personal invite in their notifications (no email is sent). Up to 5 co-hosts; they must be approved Spandan teachers.',
      'With the link or code a teacher ASKS to join (from the link, or by typing the code in Co-host Room in the sidebar); you get a notification and approve or decline in the Co-hosts window. A personal email invite can only be used by that teacher, and they join directly. The room then appears in their Dashboard, Manage and Room History with a Co-host label.',
      'Co-hosts get the same console as you: capture, Paste & Generate, Create Q, Approve & Launch, the Question Bank, Settings, leaderboard and results. Only you can end or delete the room, and only you invite or remove co-hosts.',
      'One host captures at a time. The others see "Capturing: <name>" with the live transcript and segment timer. Take over (with a confirmation) moves capture to your console and stops it on theirs.',
      'Every host gets the same review popup. The first Approve & Launch wins; the others see "Launched by <name>", and a question is never sent twice. Settings saved by any host apply to everyone at once.',
      'The link, the code and email invites work until the room ends, for at most 24 hours (make a new link after that). Make a new link to stop the old one; Turn off invite stops new requests. Teachers who already joined stay until you remove them, also after the room ends (Co-hosts in the console). Co-hosts see the room\'s student names, emails and answers, and can still open its results after it ends.',
      'The bell (left of the ⓘ button) collects your notifications: invites, requests to co-host your room and their answers, a co-host joining, or being removed from a room. A dot marks the unread ones; click one to open it.',
    ],
  },
  {
    id: 'reviewing-launching', role: T, icon: CircleCheck, title: 'Reviewing & launching questions',
    routes: [],
    body: [
      'No question reaches students until you approve it. When a generated batch is ready, a five-second chime rings, students hear their own chime at the same moment, and the Question Approval dialog opens. If you are on another tab, the browser tab title flashes "(!) Questions ready". The bell button mutes the chime on this device.',
      'In the dialog: read the question and options (the correct one is marked CORRECT), read the Explanation, click Edit to fix wording or the answer, Reject to discard a weak question, or Approve & Launch to push it to students instantly.',
      'Batch review: numbered tabs (Q1, Q2 …) step through each generated question; the progress bar tracks how far through the batch you are.',
      'Launched questions appear on every student\'s screen with the time-to-answer countdown; answers arrive live and the leaderboard updates as they do.',
    ],
  },
  {
    id: 'paste-generate', role: T, icon: ClipboardPaste, title: 'Paste & Generate (from your own text)', ordered: true,
    routes: [],
    body: [
      'Use Paste & Generate to create questions from text you already have — lecture notes, a textbook passage, an article — without lecturing live.',
      'Paste the content (at least 50 characters) and choose a Question Mode: True/False Only, or Mixed (MCQ + TF + MSQ).',
      'Your room settings (difficulty, points, time to answer, count) are applied automatically. Click Generate Questions.',
      'A chime rings when the batch is ready (students hear theirs too); review each question just like the live flow — Reject, or Launch to students, then Next Question.',
    ],
  },
  {
    id: 'create-q', role: T, icon: PenLine, title: 'Create Q (write your own question)', ordered: true,
    routes: [],
    body: [
      'Use Create Q when you want full control and no AI — you write the question yourself. (No chime for this one; it is your own typing.)',
      'Pick a Question Type: MCQ, True/False, or MSQ.',
      'Type the question, add the options with + Add Option, mark the correct one(s), set Time to answer and Points.',
      'Click Launch Question to send it straight to students with the answer timer.',
    ],
  },
  {
    id: 'leaderboard-teacher', role: T, icon: Trophy, title: 'The live leaderboard',
    routes: [],
    body: [
      'Students are ranked by points: a correct answer earns most of a question\'s points, and answering fast adds a bonus (the split is set under Settings → Advanced settings → Scoring; default 80% correctness, 20% speed). Wrong answers earn 0.',
      'The board refreshes after each segment\'s questions close. With Anonymous Leaderboard on, students see "Anonymous #rank" rows; you still see real names for the bottom share set by "Anonymity Percentage (Bottom n%)". With "Show each student their own position" on, each student also sees their own row.',
      'When you End Room, the final board settles and the results page opens.',
    ],
  },
  {
    id: 'results', role: T, icon: TrendingUp, title: 'Results & analytics',
    routes: [/^\/teacher\/room\/[^/]+\/results\/?$/],
    body: [
      'When you click End Room, Spandan compiles the room\'s results. Reopen them any time from Room History → View Results.',
      'Summary tiles: Students (everyone who joined or answered), Questions, Responses, Participation, Correct rate, Median response time, Score spread (median / mean points) and Room length.',
      'Room timeline: one column per poll at the minute it was launched, height = students who answered, colour = correct-rate band; below it the cumulative join curve shows late joiners.',
      'Participation funnel (joined → answered one → answered half → answered all) and the score distribution (two humps = two groups in the room).',
      'Correct rate per question (sorted) and Speed vs accuracy (median response time against correct rate: slow-and-wrong = the class struggled, fast-and-wrong = a misconception). By lecture segment shows where the class got lost.',
      'Question-wise analysis: every question with difficulty (share correct), discrimination (point-biserial — above 0.3 good, below 0.2 weak), median time and flags (too easy, hard, low discrimination, dead distractor). Click a row for the answer distribution, the explanation and who got it wrong.',
      'Students × questions heatmap: one cell per student per question (correct, wrong, no answer), sorted by points.',
      'Download questions exports every question with its options as PDF (via the print dialog → Save as PDF) or CSV, either as an Answer key (✓ on correct options, explanations, stats) or a Student copy (a handout without answers). Responses CSV downloads every answer.',
      'Each student gets a personal results page: their rank (hidden when the leaderboard is anonymous), points, correct rate and median time against the class, and a per-question breakdown with their own answer highlighted. No other student is named.',
    ],
  },
  {
    id: 'history-export', role: T, icon: HistoryIcon, title: 'Room history & exporting data',
    routes: [/^\/teacher\/room-history\/?$/],
    body: [
      'Room History lists every ended room as a card, newest first, with its code and end date.',
      'View Results → reopens the full analytics for that room. CSV downloads the room\'s responses as a spreadsheet for your own records or grading.',
      'Tip: use the CSV export to keep an offline gradebook or to analyse participation across many rooms.',
    ],
  },
  {
    id: 'approvals', role: T, icon: ShieldCheck, title: 'Approving teachers (admins)', adminOnly: true,
    routes: [/^\/admin\/?$/],
    body: [
      'New Teach-role sign-ups wait in Approvals until an admin approves them; until then they cannot sign in.',
      'Open Approvals from the sidebar, review the pending registrations, and approve or reject each one. Approved teachers can sign in immediately.',
    ],
  },

  // ───────────────────────────── Student ─────────────────────────────
  {
    id: 's-getting-started', role: S, icon: Rocket, title: 'Getting started',
    routes: [],
    body: [
      'Spandan is where your teacher\'s live poll questions appear. You join a room with a short code, answer each question against a timer, and watch your place on the leaderboard.',
      'Create an account with the Learn role (active immediately) or sign in with Google. Use the Dark / Light button top-right to switch theme.',
      'Help is always one click away: the ⓘ button in the header opens this guide on the section for the page you are on, with search. Press ? to open it too. Every page has a short guided tour that runs on your first visit; replay it with "Take this page\'s tour" at the top of this popup.',
    ],
  },
  {
    id: 's-dashboard', role: S, icon: LayoutDashboard, title: 'Your dashboard',
    routes: [/^\/student\/?$/],
    body: [
      'The Quick Join box on your dashboard takes a room code and drops you straight into the room.',
      'Sidebar: Dashboard (home), Join Room (same thing on its own page), Room History (your past rooms and personal results).',
    ],
  },
  {
    id: 'joining', role: S, icon: LinkIcon, title: 'Joining a room', ordered: true,
    routes: [/^\/student\/join-room\/?$/],
    body: [
      'Get the six-letter room code from your teacher.',
      'Enter it in Quick Join on your Dashboard or on the Join Room page and press Join.',
      'You land in the live room — wait there for the teacher\'s first question. Keep this tab open.',
    ],
  },
  {
    id: 'answering', role: S, icon: CircleHelp, title: 'Answering questions', ordered: true,
    routes: [/^\/student\/session\/[^/]+\/?$/],
    body: [
      'When the teacher\'s questions are ready, a five-second chime rings so you know it is question time (once per segment). If your browser blocked the sound, tap "Enable sound" once; the bell button next to Leave mutes it on this device. If your teacher turns chimes off for the class, the bell is greyed out and there is no chime.',
      'When the teacher launches a poll, the question takes over your screen with a large countdown (the teacher\'s time to answer).',
      'Pick your answer: MCQ and True/False want one choice; MSQ (multiple-select) wants every correct option — select all that apply. It locks in and Answer Submitted appears.',
      'Answer before the timer runs out — a correct answer earns most of the points and answering fast adds a bonus. Between questions you see Waiting for Next Question with your Past Questions and the Leaderboard.',
    ],
  },
  {
    id: 'video-mode-rooms', role: S, icon: Clapperboard, title: 'Video-mode rooms',
    routes: [],
    body: [
      'Some rooms play a YouTube video or live stream inside the page instead of the teacher speaking. Just watch along.',
      'Recorded video: you CAN pause and rewind to review earlier parts, but you cannot skip ahead of where the class has reached.',
      'Live stream: it plays in real time at the live edge — you cannot rewind or pause.',
      'When the teacher\'s questions are ready, the video pauses automatically and the question appears; it resumes on its own once the poll closes.',
    ],
  },
  {
    id: 'fullscreen', role: S, icon: Maximize, title: 'Full screen & answering',
    routes: [],
    body: [
      'You can make the video full screen to watch it larger.',
      'IMPORTANT: in full screen a poll still appears and you WILL see the question — but you will NOT be able to select your answer from there.',
      'When a question comes up, exit full screen to answer. Then you can go full screen again.',
    ],
  },
  {
    id: 's-leaderboard', role: S, icon: Trophy, title: 'Leaderboard',
    routes: [],
    body: [
      'Your score builds up across the whole room from your correct answers and how quickly you answer.',
      'Your teacher may run an anonymous leaderboard — then rows show "Anonymous #rank" instead of names.',
      'The final leaderboard appears once the teacher ends the room.',
    ],
  },
  {
    id: 's-results', role: S, icon: TrendingUp, title: 'Your results',
    routes: [/^\/student\/room\/[^/]+\/results\/?$/],
    body: [
      'When the teacher ends the room you are taken to your personal results. The tiles at the top show your rank (hidden if the leaderboard is anonymous), points, correct rate, median time, best streak and how many questions you answered, each next to the class figure.',
      'Below the tiles: your points through the session; you vs the class per question; the Question-wise analysis (your result, time and points next to the class figures for every question, filterable to Wrong or Not answered; click a row for the correct answer, your pick, how the class answered and the explanation); and where you sit in the class score distribution. No other student is named.',
      'Reopen any past room\'s results from Room History.',
    ],
  },
  {
    id: 's-history', role: S, icon: HistoryIcon, title: 'Room history',
    routes: [/^\/student\/room-history\/?$/],
    body: [
      'Room History lists the rooms you have taken part in, newest first. View Results reopens your personal results for that room.',
    ],
  },

  // ───────────────────────────── Both ─────────────────────────────
  {
    id: 'account-profile', role: B, icon: UserIcon, title: 'Your profile & account',
    routes: [/^\/(teacher|student)\/profile\/?$/],
    body: [
      'Open your profile from the avatar menu top-right. You can update your name, photo, contact details, bio and (for teachers) department, employee ID and qualifications.',
      'Change your password from the same page. Forgot it? Use "Forgot Password?" on the sign-in screen.',
      'The Dark / Light button switches theme; the choice is remembered on this device.',
    ],
  },
]

export function sectionsForRole(role, user) {
  if (role === G) return HELP_SECTIONS.filter(s => s.role === G)          // signed out: landing-page guide only
  return HELP_SECTIONS.filter(s => (s.role === role || s.role === B) && (!s.adminOnly || user?.isAdmin))
}

// Best section for the current page: first section (for this role) whose routes match the pathname.
export function sectionForPath(pathname, role, user) {
  const list = sectionsForRole(role, user)
  return list.find(s => s.routes.some(r => r.test(pathname))) || list[0] || null
}

export function searchSections(sections, query) {
  const q = (query || '').trim().toLowerCase()
  if (!q) return sections
  return sections.filter(s => s.title.toLowerCase().includes(q) || s.body.some(line => line.toLowerCase().includes(q)))
}
