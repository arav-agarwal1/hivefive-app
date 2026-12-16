# HiveFive

**Turn "maybe later" into "see you at 6:30."**

HiveFive is a full-stack web app that helps small friend groups ("hives") actually make plans. Members propose events, everyone swipes yes or no on the invite, and a per-hive AI assistant called **Buzz** jumps into the group chat to nudge the plan along: asking what cuisine people want for dinner, flagging that someone already has a packed calendar today, or suggesting a time. Webcam reactions, captured (with camera permission) while a member looks at an invite, feed a per-event sentiment view so the group can see how an idea actually landed.

It was built by the HiveFive team as a student team project.

---

## Features

- **Google sign-in and profiles.** Firebase Authentication (Google popup). New users build a profile with school, major, hobbies, residence hall, hometown, birthday and a profile photo (stored in Firebase Storage).
- **Hives.** Create a group of two or more people, invite members by email, set an activity frequency (daily, weekly, biweekly, monthly, spontaneous), and optionally a default location. Members can leave a hive at any time.
- **Events with location.** Create an event with a title, description and a place picked with Google Places autocomplete or by clicking the map. The backend's hive agent attaches proposed time slots, using members' calendar availability where it has it and otherwise defaults based on the hive's activity frequency.
- **Swipe to decide.** Invites are shown as full-screen, Tinder-style cards (`react-tinder-card`). Swipe right to accept and left to decline; the backend records accepted/declined lists, response time and an interaction log per swipe.
- **Reaction capture.** While an invite card is open, the browser (once the user grants camera permission) records a short webcam clip and runs [face-api.js](https://github.com/justadudewhohacks/face-api.js) expression detection client-side (every 500 ms). The clip goes to Firebase Storage and the detected emotions travel with the swipe.
- **Sentiment graph.** Each event shows a breakdown of the emotions detected across members' reactions (Recharts), next to who accepted and who declined.
- **Buzz, the hive chatbot.** Each hive has a group chat (polled every 3 s) with message reactions. Buzz replies when it is mentioned (`@buzz`), on planning keywords or questions, and automatically after a new event is created. Its prompt is grounded in hive context: members' profiles, upcoming events, accept/decline history, recent gallery activity and members' calendars. It runs on Gemini (API key) or Vertex AI (service account) and falls back to canned, context-aware replies when no AI credentials are set.
- **Hive gallery.** Upload photos and videos per hive or per event to Firebase Storage. Members can leave a text review and rating per item, and the backend can score images for facial sentiment with the Google Cloud Vision API.
- **Personal calendar.** A built-in calendar for personal events (CRUD via `/api/user-calendar`) that Buzz uses to spot over-scheduled members. A Google Calendar OAuth integration (free/busy lookup) is also scaffolded; see [Known limitations](#known-limitations).
- **Map views.** Event and hive locations on Google Maps, with GeoJSON points and `2dsphere` indexes in MongoDB.

## Tech stack

| Layer | Technology |
| --- | --- |
| Frontend | React 18, Vite 5, React Router 6, TanStack Query 5, Zustand, Tailwind CSS, Framer Motion, lucide-react |
| UI extras | `react-tinder-card` (swipe deck), Recharts (sentiment chart), `@react-google-maps/api` (maps and Places) |
| On-device ML | face-api.js (tiny face detector, 68-point landmarks, expression net) |
| Backend | Node.js 18+, Express 4 (ES modules), Mongoose 8, Multer |
| Database | MongoDB (Atlas or self-hosted) |
| Auth and storage | Firebase Authentication (client), Firebase Admin SDK (server-side ID-token verification), Firebase Storage |
| AI | Google Gemini (`@google/generative-ai`) or Vertex AI (`@google-cloud/vertexai`), Google Cloud Vision |
| Integrations | Google Calendar API (`googleapis`), Google Maps JavaScript API |
| Deploy configs | Vercel or Netlify (frontend), Railway, Procfile or Docker (backend) |

## Architecture

```
 Browser (React + Vite)
   |-- Firebase Auth (Google sign-in) --> ID token
   |-- Firebase Storage  <-- profile photos, gallery media, reaction clips
   |-- face-api.js (runs locally, weights loaded from CDN)
   |-- Google Maps JS API (maps, Places autocomplete)
   |
   |  REST /api/*  (Authorization: Bearer <Firebase ID token>)
   v
 Express API (backend/src/server.js)
   |-- middleware/auth.js    verifies the ID token with the Firebase Admin SDK
   |-- routes/               users, hives, events, media, chat, calendar, user-calendar
   |-- services/buzzService  Gemini / Vertex AI chatbot with hive context
   |-- services/hiveAgent    proposes event times from availability
   |-- services/vertexAI     Cloud Vision face sentiment for gallery media
   v
 MongoDB (Mongoose models: User, Hive, Event, Chat, Media,
          InteractionLog, UserCalendarEvent)
```

The browser talks to Firebase directly for sign-in and file uploads; everything else goes through the Express API, which trusts only Firebase-verified identities and stores app data in MongoDB.

## Repository layout

```
.
├── backend/
│   ├── src/
│   │   ├── server.js            Express app, CORS, route mounting
│   │   ├── config/database.js   MongoDB connection
│   │   ├── middleware/auth.js   Firebase ID-token verification
│   │   ├── models/              Mongoose schemas
│   │   ├── routes/              REST endpoints
│   │   └── services/            Buzz (Gemini/Vertex), hive agent, Calendar, Vision
│   ├── scripts/                 DB connection test and one-off data-fix scripts
│   └── .env.example
├── frontend/
│   ├── src/
│   │   ├── pages/               Login, profile, dashboard, hive, event, create-hive
│   │   ├── components/          BuzzChat, EventSwipe, ReactionRecorder, Gallery, maps...
│   │   ├── config/              api.js (axios), firebase.js, maps.js
│   │   ├── contexts/            Google Maps loader
│   │   └── store/               Zustand auth store
│   ├── public/                  Logos and background art
│   └── .env.example
├── docs/DEPLOYMENT.md           Hosting notes
├── firebase-storage.rules       Firebase Storage security rules
├── firebase-firestore.rules     Deny-all placeholder (Firestore is unused)
├── cors.json                    Storage bucket CORS config for local dev
├── Dockerfile, Procfile, railway.json, vercel.json, netlify.toml
└── package.json                 Root scripts to run both apps together
```

## Local setup

### Prerequisites

- Node.js 18 or newer and npm
- A MongoDB database (a free MongoDB Atlas cluster works)
- A Firebase project with **Authentication (Google provider)** and **Storage** enabled, plus a web app registered in it
- Optional: a Gemini API key (Google AI Studio) or a Google Cloud project with Vertex AI, a Google Maps JavaScript API key with the Places library, and Google OAuth credentials for Calendar

### 1. Install dependencies

```bash
npm install          # root (installs `concurrently`)
npm run install:all  # root + frontend + backend
```

### 2. Configure the backend

```bash
cp backend/.env.example backend/.env
```

Fill in `MONGODB_URI`, then provide Firebase Admin credentials: in the Firebase console go to **Project settings, Service accounts, Generate new private key**, save the file as `backend/firebase-admin-sdk.json` (ignored by git), or paste the minified JSON into `FIREBASE_ADMIN_SDK`.

Check the database connection with:

```bash
cd backend && node scripts/test-mongodb-connection.js
```

### 3. Configure the frontend

```bash
cp frontend/.env.example frontend/.env.local
```

Copy your Firebase web app config (**Project settings, General, Your apps**) into the `VITE_FIREBASE_*` variables. Add a Google Maps key if you want maps.

In the Firebase console, add `localhost` under **Authentication, Settings, Authorized domains**, and publish the rules in `firebase-storage.rules` to Storage. If uploads fail with CORS errors in local development, apply `cors.json` to your bucket with `gsutil cors set cors.json gs://<your-bucket>`.

### 4. Run

```bash
npm run dev           # frontend on :3000 and backend on :5001 together
# or separately:
cd backend  && npm run dev
cd frontend && npm run dev
```

Open http://localhost:3000, sign in with Google, create your profile, then create a hive. The Vite dev server proxies `/api` to `http://localhost:5001`. Health check: `GET http://localhost:5001/api/health`.

## Environment variables

### Backend (`backend/.env`)

| Variable | Required | Description | Example / placeholder |
| --- | --- | --- | --- |
| `MONGODB_URI` | Yes | MongoDB connection string. The `hivefive` database is used if none is given. | `mongodb+srv://<db_user>:<db_password>@<cluster-host>/hivefive` |
| `FIREBASE_ADMIN_SDK` | One of these two | Service-account JSON, minified to one line (best for hosted deploys). | `{"type":"service_account",...}` |
| `FIREBASE_ADMIN_SDK_PATH` | One of these two | Path to the service-account JSON file. | `./firebase-admin-sdk.json` |
| `PORT` | No | API port. | `5001` |
| `NODE_ENV` | No | Defaults to `production` in `.env.example`. `development` allows **all** CORS origins and adds error details to 500 responses; use it only on your own machine (localhost:3000 is allowed either way). | `production` |
| `TRUST_PROXY` | Behind a proxy | Number of reverse-proxy hops (usually `1` on Railway/Render/Heroku) so rate limiting sees real client IPs. Leave unset if clients connect directly. | `1` |
| `API_RATE_LIMIT_PER_15_MIN` | No | Per-IP request limit for `/api` per 15 minutes. | `600` |
| `CHAT_RATE_LIMIT_PER_MINUTE` | No | Per-user limit on chat posts (which can call Gemini/Vertex AI). | `20` |
| `FRONTEND_URL` | In production | Comma-separated allowed CORS origins in addition to localhost:3000. | `https://<your-frontend-domain>` |
| `GEMINI_API_KEY` | No | Enables Buzz through the Gemini API. | `<your-gemini-api-key>` |
| `VERTEX_AI_PROJECT_ID` | No | GCP project for Vertex AI (Buzz) and Cloud Vision. | `<your-gcp-project-id>` |
| `VERTEX_AI_LOCATION` | No | Vertex AI region. | `us-central1` |
| `GOOGLE_APPLICATION_CREDENTIALS` | No | Path to a GCP service-account key for Vertex AI and Vision. | `./service-account.json` |
| `GOOGLE_CLIENT_ID` | No | Google OAuth client for Calendar. | `<your-oauth-client-id>` |
| `GOOGLE_CLIENT_SECRET` | No | Google OAuth client secret. | `<your-oauth-client-secret>` |
| `GOOGLE_REDIRECT_URI` | No | OAuth redirect URI registered in Google Cloud. | `http://localhost:5001/api/calendar/callback` |

Without any AI credentials the API still runs and Buzz answers with built-in fallback replies.

### Frontend (`frontend/.env.local`)

| Variable | Required | Description | Example / placeholder |
| --- | --- | --- | --- |
| `VITE_FIREBASE_API_KEY` | Yes | Firebase web API key. | `<your-firebase-web-api-key>` |
| `VITE_FIREBASE_AUTH_DOMAIN` | Yes | Firebase auth domain. | `<your-project-id>.firebaseapp.com` |
| `VITE_FIREBASE_PROJECT_ID` | Yes | Firebase project ID. | `<your-project-id>` |
| `VITE_FIREBASE_STORAGE_BUCKET` | Yes | Storage bucket. | `<your-project-id>.firebasestorage.app` |
| `VITE_FIREBASE_MESSAGING_SENDER_ID` | Yes | Sender ID. | `<your-sender-id>` |
| `VITE_FIREBASE_APP_ID` | Yes | Firebase web app ID. | `<your-firebase-app-id>` |
| `VITE_FIREBASE_MEASUREMENT_ID` | No | Google Analytics measurement ID. | `<your-measurement-id>` |
| `VITE_GOOGLE_MAPS_API_KEY` | No | Maps JavaScript API key (Places library). Map features are disabled without it. | `<your-google-maps-api-key>` |
| `VITE_API_BASE_URL` | No | Backend base URL. | `http://localhost:5001/api` |
| `VITE_FACE_API_MODEL_URL` | No | Where to load face-api.js weights from. | jsDelivr CDN by default, or `/models` |

The app stops at startup with a clear error listing any missing `VITE_FIREBASE_*` variables. Everything prefixed `VITE_` ends up in the browser bundle, so restrict your Google API keys by HTTP referrer in Google Cloud Console.

### face-api.js model weights

The weights are **not** checked into this repo. By default `ReactionRecorder` loads them at runtime from the jsDelivr CDN (`https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model`). To self-host them, download these files from the [`@vladmandic/face-api` model folder](https://github.com/vladmandic/face-api/tree/master/model) or the original [face-api.js weights](https://github.com/justadudewhohacks/face-api.js/tree/master/weights) into `frontend/public/models/` and set `VITE_FACE_API_MODEL_URL=/models`:

- `tiny_face_detector_model-weights_manifest.json` and `tiny_face_detector_model-shard1`
- `face_landmark_68_model-weights_manifest.json` and `face_landmark_68_model-shard1`
- `face_recognition_model-weights_manifest.json` and `face_recognition_model-shard1`
- `face_expression_model-weights_manifest.json` and `face_expression_model-shard1`

If the CDN load fails, the component also tries `/models` before giving up. Reaction capture is then disabled and swiping still works.

## API overview

All routes are under `/api` and require `Authorization: Bearer <Firebase ID token>`, except `/api/health`.

| Area | Endpoints |
| --- | --- |
| Auth and users | `GET /auth/me`, `GET /users/me`, `GET /users/:id`, `POST /users`, `PUT /users/:id` |
| Hives | `GET /hives`, `GET /hives/:id`, `POST /hives`, `PUT /hives/:id`, `POST /hives/:id/members`, `DELETE /hives/:id/members/me` |
| Events | `GET /events/hive/:hiveId`, `GET /events/:id`, `POST /events`, `PUT /events/:id`, `DELETE /events/:id`, `POST /events/:id/swipe` |
| Media | `GET /media/hive/:hiveId`, `GET /media/event/:eventId`, `POST /media`, `POST /media/:id/reviews` |
| Chat and Buzz | `GET /chat/:hiveId`, `POST /chat/:hiveId`, `POST /chat/:hiveId/messages/:messageId/reactions`, `DELETE /chat/:hiveId`, `POST /chat/:hiveId/event-followup/:eventId` |
| Calendar | `GET /user-calendar`, `GET/PUT/DELETE /user-calendar/:id`, `POST /user-calendar`, `GET /calendar/auth-url`, `GET /calendar/callback`, `GET /calendar/availability` |

## Deployment

The frontend is a static Vite build (Vercel or Netlify; configs included) and the backend is a long-running Node server (Railway, Render, Fly, a VM, or the included `Dockerfile`). See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for step-by-step notes. In short:

1. Deploy the backend with the variables above, including `NODE_ENV=production`, `FRONTEND_URL=https://<your-frontend-domain>` and, behind a platform proxy, `TRUST_PROXY=1`.
2. Deploy `frontend/` with the `VITE_*` variables and `VITE_API_BASE_URL=https://<your-backend-domain>/api`.
3. Add your frontend domain to Firebase **Authorized domains** and to your Maps key's referrer restrictions.

## Known limitations

- **Google Calendar OAuth is incomplete.** `/api/calendar/callback` sits behind the same bearer-token middleware as the other routes, but Google's redirect does not carry that header, so the refresh token is never stored. The free/busy lookup and hive-agent scheduling are written, but they only take effect once that flow is reworked, for example by passing a signed `state` parameter. The built-in personal calendar works on its own.
- **Chat is polled**, not pushed (TanStack Query refetches every 3 s).
- **Gallery sentiment** uses Cloud Vision only when Google Cloud credentials are configured; otherwise it stores a fixed mock score.
- This is a student project: there are no automated tests.
- **Access control lives in the API.** Hive, event, media and chat routes check hive membership through one shared helper (`backend/src/middleware/hiveAccess.js`); non-members get 404. `GET /users/:id` returns your full profile to you, a public subset (name, photo, major, hobbies) to people who share a hive with you, and 404 to everyone else. Only an event's creator (or the hive creator) can edit or delete it, and edits are limited to title, description, location and times. Only the hive creator can change hive settings, add members or clear the chat; hives created before the `createdBy` field existed treat their first member as the creator.
- **Members are added without consent.** A hive creator can add any registered user by email (at creation or later); there is no invite/accept flow, and the added user's name, photo, major and hobbies become visible to that hive.
- **Storage reads are not hive-scoped.** Firebase Storage rules can't see hive membership (it lives in MongoDB), so any signed-in user can read a file whose path they know, and anyone holding a download URL (which embeds a token) can fetch it without signing in. Writes and deletes are limited to the uploader's own `{uid}` path, and the API only records file URLs under the caller's uid for that hive. Scoping reads would need custom claims or serving files through the API. Files uploaded before the path change are read-only.
- **Rate limits are in-memory.** `express-rate-limit` uses its default memory store, so limits reset on restart and aren't shared across instances; use a shared store (e.g. Redis) if you scale out.
- **Verbose logging remains** in places (swipe flow, Buzz service, upload steps). Emails, uids, request bodies, download URLs and chat text are no longer logged, but review logs before handling real user data.
- Reaction clips and swipe emotion data are stored as sent by the client; the API caps their size but can't verify them.

## Privacy note

Reaction capture uses the camera and runs facial-expression detection in the browser. Recording starts automatically on the invite screen once the browser has camera permission, so the only gate today is that browser prompt. If you deploy this for real users, tell them clearly what is recorded, where the clips are stored (your Firebase Storage bucket), and who in the hive can see them.

## License

[MIT](LICENSE). Copyright (c) 2026 the HiveFive authors.
