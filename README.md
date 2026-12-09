# BloomPath

BloomPath is a calm, colourful learning playground for children and learners with special learning needs. It offers short activities that can be played at an individual pace, with supportive feedback and optional read-aloud speech. Teachers can optionally set a daily learning-time limit for each student.

> **Learn at your pace. Grow in your own way.**

BloomPath is a college project practice tool, not a medical or therapy service.

## Who it is for

The project is intended for learners who benefit from simple, low-pressure practice with basic computer interaction, early learning concepts, communication, and everyday routines. Students sign in with a teacher-provided classroom code, their character, and their assigned secret picture. Teachers can open their own classroom without an administrator approval step. Parent accounts and existing parent-to-student links are supported, but the old invitation-code screens are no longer part of the current frontend.

## Implemented features

- **Five learning areas and thirteen activities**, defined in [`data/activities.json`](data/activities.json):
  - **Learn:** Find the letter; Count the objects; Counting Coins; Typing Garden
  - **Spot and Match:** Match the shape; Match the colour
  - **Remember:** Matching pairs; What comes next?; Remember the sequence
  - **Talk:** How do I feel?; What do I need?
  - **Daily Life:** Morning routine; What should I wear?
- Five reusable activity templates: multiple choice, ordering, matching pairs, sequence memory, and typing practice.
- Students follow the ordered activities at teacher-assigned Easy, Medium, or Hard difficulty. Completed activities can be repeated; each activity awards a permanent star only once.
- Typing Garden includes Letter Garden and Word Garden, optional read-aloud, physical and on-screen keyboards, and practice details.
- Student profiles and answer-checked progress are managed through the configured Supabase project. Student guest sign-in and student self-registration are not provided.
- Accessibility options for text size, high contrast, easy-to-read spacing/font, and reduced motion.
- Optional browser speech synthesis with voice and speed settings. Written instructions remain available without speech.
- Keyboard focus styles, skip links, labels, and live feedback for activity responses.
- Supabase-backed teacher classroom with six desks, student profiles, atomic student-login setup, parent links, progress, permanent reviews, and parent-teacher messaging. An owning teacher can create a parent account through a secured Edge Function; setup requirements are in [`supabase/README.md`](supabase/README.md).
- Parent registration, child-specific progress and review pages, message replies, and Bloom Buddy notifications. Existing parent links are preserved, with historical data remaining readable after archive.
- Approximate learning-session tracking with interruption caps; it is not a precise measure of attention or screen visibility.
- Optional teacher-controlled daily learning-time limits, enforced by the database when the corresponding Supabase migration is applied. New students have no limit unless a teacher sets one; limits reset at midnight UTC.

## Technology

- Semantic HTML5, CSS, and vanilla JavaScript ES modules
- Vite for development and multi-page production builds
- Static activity data in JSON
- Browser `localStorage` for accessibility settings and legacy local profile/progress utilities
- Supabase RPCs for authenticated student sessions, answer checking, and cloud progress
- Browser Web Speech API for optional read-aloud speech
- Supabase JavaScript client for optional authenticated adult and assigned-student features

Local settings and legacy local profile/progress data are not private from other people using the same browser. Current student activities require a server-issued practice session; activity answer checking and cloud progress use Supabase RPCs. The Supabase migrations have not been applied to the live project. No service-role key belongs in frontend environment variables.

## Run locally

Install Node.js **20.19+** or **22.12+**, then from the repository root run:

```bash
npm ci
npm run dev
```

Open the local URL printed by Vite (usually `http://localhost:5173`). Use the Vite server rather than opening an HTML file directly so JavaScript modules and activity data load correctly.

## Development and production build

Start the local development server:

```bash
npm run dev
```

Create an optimized production build in `dist/`:

```bash
npm run build
```

Serve that build locally for a production-preview check:

```bash
npm run preview
```

The app has six HTML entry pages: `index.html`, `pages/activities.html`, `pages/activity.html`, `pages/login.html`, `pages/dashboard.html`, and `pages/settings.html`. Vite's multi-page build configuration is in [`vite.config.js`](vite.config.js).

## Project structure

```text
.
├── index.html                 # Home and learning-area links
├── pages/                     # Activities, activity, profile, and settings pages
├── css/                       # Base styles, components, and accessibility themes
├── data/activities.json       # Learning areas and activity content
├── js/                        # Page logic, Auth, profiles, progress, speech, and UI
│   └── activities/            # Choice, ordering, pairs, and typing activity templates
├── supabase/
│   ├── migrations/            # Ordered, NOT EXECUTED SQL migrations
│   └── functions/             # Server-side account deletion function
├── package.json               # Vite commands and dependency manifest
├── package-lock.json          # Locked npm dependency versions
└── vite.config.js             # Multi-page production build configuration
```

## Not yet verified or fully tamper-resistant

- Original recorded voice clips. The current app uses browser speech synthesis; it includes a hook for optional clips, but no recordings are supplied.
- SQL migrations and Edge Function have not been run or deployed to the existing Supabase project.
- The teacher-controlled daily time-limit migration is newly added and has only source-level tests so far. It has not been applied to local or production Supabase.
- Database permissions, Auth dashboard settings, email delivery, and end-to-end account flows have not been verified against a real Supabase instance.
- Supabase-backed answer grading and progress are implemented in source migrations, but have not been verified against a live or staging database. The public activity catalog contains presentation data, not answer keys.
- Offline PWA support.

No hosted demo URL or user-outcome statistics are provided in this repository.
