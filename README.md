# BloomPath

BloomPath is a calm, colourful learning playground for children and learners with special learning needs. It offers short activities that can be played at an individual pace, with supportive feedback and optional read-aloud speech. Teachers can optionally set a daily learning-time limit for each student.

> **Learn at your pace. Grow in your own way.**

BloomPath is a college project practice tool, not a medical or therapy service.

## Who it is for

The project is intended for learners who benefit from simple, low-pressure practice with basic computer interaction, early learning concepts, communication, and everyday routines. For student entry, a teacher signs in on the device, then the learner chooses their name and character. The teacher's authenticated session scopes the roster; the learner's choice is not identity verification. Teachers can open their own classroom without an administrator approval step. Parent accounts and existing parent-to-student links are supported, but the old invitation-code screens are no longer part of the current frontend.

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
- Supabase-backed teacher classroom with six desks, student profiles, teacher-supervised student entry, parent links, progress, permanent reviews, and parent-teacher messaging. An owning teacher can create a parent account through a secured Edge Function; setup requirements are in [`supabase/README.md`](supabase/README.md).
- Parent registration, child-specific progress and review pages, message replies, and Bloom Buddy notifications. Existing parent links are preserved, with historical data remaining readable after archive.
- Approximate learning-session tracking with interruption caps; it is not a precise measure of attention or screen visibility.
- Optional teacher-controlled daily learning-time limits, enforced by the database when the corresponding Supabase migration is applied. New students have no limit unless a teacher sets one; limits reset at midnight UTC.
- Teacher-supervised student handoff that issues a four-hour, server-checked practice capability and signs the adult out locally before activities open. Student self-entry by classroom code or secret picture is disabled by the newest migration.
- Bloom Buddy has a student chat interface and a Supabase Edge Function prepared to call OpenAI's Responses API. It validates the active practice capability, limits usage, checks input and output with moderation, filters common private details, and does not store conversation text. Live responses remain disabled until a server-side API key and the required zero-data-retention account setting are configured.

## Technology

- Semantic HTML5, CSS, and vanilla JavaScript ES modules
- Vite for development and multi-page production builds
- Static activity data in JSON
- Browser `localStorage` for accessibility settings and legacy local profile/progress utilities
- Supabase RPCs for teacher-authorized student sessions, answer checking, and cloud progress
- Browser Web Speech API for optional read-aloud speech
- Supabase JavaScript client for authenticated adult features and scoped student sessions
- Supabase Edge Functions for server-side parent-account creation and optional Bloom Buddy AI

Local settings and legacy local profile/progress data are not private from other people using the same browser. Student name-and-character selection is a teacher-supervised convenience flow, not strong authentication. Current student activities require a server-issued practice session; activity answer checking and cloud progress use Supabase RPCs. The Supabase migrations have not been applied to the live project. No service-role or AI provider key belongs in frontend environment variables.

## Run locally

Install Node.js **20.19+** or **22.12+**, then from the repository root run:

```bash
npm ci
npm run dev
```

Open the local URL printed by Vite (usually `http://localhost:5173`). Use the Vite server rather than opening an HTML file directly so JavaScript modules and activity data load correctly.

For a disposable hosted staging project, keep its browser settings separate from `.env.local`:

```powershell
Copy-Item .env.staging.example .env.staging.local
npm run dev -- --mode staging
```

Fill only the staging URL and publishable key in `.env.staging.local`; it is ignored by Git. Confirm the displayed Supabase project in the Supabase dashboard is the disposable staging project before signing in. This configures the app client only; database migration access must be authenticated separately through the Supabase CLI. Do not put service-role, database-password, access-token, or OpenAI secrets in either Vite env file.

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

### Deploy to a static host

1. Configure the build environment with `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` from `.env.example`. These are browser-visible project settings; never add a service-role key, database password, or AI provider key.
2. Run `npm ci` and `npm run build` from the project root.
3. Publish the contents of `dist/` to a static web host. Do not upload `.env.local`, `node_modules/`, or the repository's `.git/` directory.
4. In Supabase Auth, set the site's deployed origin and allow the exact deployed login redirect ending in `/pages/login.html`. Set the deployed origin as the `APP_ORIGIN` secret for server-side Edge Functions.
5. Deploy database migrations and Edge Functions only after reviewing the target schema and staging behavior. Follow [database setup](./BLOOMPATH_DATABASE_SETUP.md); this repository's migration files are not confirmation that they have been applied remotely.
6. Verify teacher/parent sign-in and the required redirects using disposable accounts before a demonstration. Bloom Buddy AI additionally needs the server-side configuration described in [AI handover](./BLOOMPATH_AI_HANDOVER.md).

The app has six HTML entry pages: `index.html`, `pages/activities.html`, `pages/activity.html`, `pages/login.html`, `pages/dashboard.html`, and `pages/settings.html`. Vite's multi-page build configuration is in [`vite.config.js`](vite.config.js).

## Handover documents

- [Final implementation report](./BLOOMPATH_FINAL_IMPLEMENTATION_REPORT.md)
- [Database setup and migration review](./BLOOMPATH_DATABASE_SETUP.md)
- [Bloom Buddy AI handover](./BLOOMPATH_AI_HANDOVER.md)
- [Test report](./BLOOMPATH_TEST_REPORT.md)
- [Local demo checklist](./BLOOMPATH_DEMO_GUIDE.md)
- [Implementation checklist](./BLOOMPATH_IMPLEMENTATION_CHECKLIST.md)
- [Recovery and requirement status](./BLOOMPATH_RECOVERY_CHECKLIST.md)
- [Staging handover and preflight](./BLOOMPATH_STAGING_HANDOVER.md)
- [Staging database investigation](./BLOOMPATH_STAGING_INVESTIGATION_REPORT.md)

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
