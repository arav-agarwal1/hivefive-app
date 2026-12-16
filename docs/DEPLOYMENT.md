# Deploying HiveFive

HiveFive has two deployable parts:

- **frontend/**: a static Vite build. Any static host works; configs for Vercel (`frontend/vercel.json`) and Netlify (`netlify.toml`) are included.
- **backend/**: a long-running Express server. Configs are included for Railway (`railway.json`), Procfile-based hosts (`Procfile`) and Docker (`Dockerfile`).

Every value below is a placeholder. Keep real values in your host's secret or environment settings, never in the repo.

## 1. Backend

### Railway, Render or similar

1. Create a service from the repo with **root directory** `backend`.
2. Build command `npm install`, start command `npm start`.
3. Set the environment variables:

   ```
   NODE_ENV=production
   PORT=5001                      # many hosts inject PORT themselves
   MONGODB_URI=mongodb+srv://<db_user>:<db_password>@<cluster-host>/hivefive?retryWrites=true&w=majority
   FIREBASE_ADMIN_SDK=<service-account JSON minified to one line>
   FRONTEND_URL=https://<your-frontend-domain>
   TRUST_PROXY=1                  # platform proxy in front; lets rate limiting see client IPs
   # optional
   GEMINI_API_KEY=<your-gemini-api-key>
   VERTEX_AI_PROJECT_ID=<your-gcp-project-id>
   VERTEX_AI_LOCATION=us-central1
   GOOGLE_CLIENT_ID=<your-oauth-client-id>
   GOOGLE_CLIENT_SECRET=<your-oauth-client-secret>
   GOOGLE_REDIRECT_URI=https://<your-backend-domain>/api/calendar/callback
   ```

4. Check `https://<your-backend-domain>/api/health` and look for `{"status":"ok"}`.

### Docker

```bash
docker build -t hivefive-api .
docker run -p 5001:5001 --env-file backend/.env hivefive-api
```

## 2. Database (MongoDB Atlas)

1. Create a cluster and a database user with read/write access.
2. Under **Network Access**, allow your backend host's egress IPs. Use `0.0.0.0/0` only if your host has no fixed IPs.
3. Use the cluster's connection string as `MONGODB_URI`.

`backend/scripts/test-mongodb-connection.js` checks the connection using `backend/.env`.

## 3. Frontend

### Vercel

1. Import the repo and set **Root Directory** to `frontend` (Framework: Vite, output `dist`).
2. Add the `VITE_*` variables from `frontend/.env.example`, with `VITE_API_BASE_URL=https://<your-backend-domain>/api`.
3. `frontend/vercel.json` rewrites non-API paths to `index.html` for client-side routing.

### Netlify

`netlify.toml` builds from `frontend/` and publishes `frontend/dist`. Set the same `VITE_*` variables. If you want Netlify to proxy `/api/*`, replace `https://your-backend-url.com` in `netlify.toml` with your backend's URL. Otherwise just set `VITE_API_BASE_URL`.

> The root `vercel.json` contains a similar `/api` rewrite placeholder for deploying from the repo root. Most setups only need `frontend/vercel.json`.

## 4. Firebase and Google Cloud

- **Authentication:** enable the Google provider and add your frontend domain under **Authorized domains**.
- **Storage:** publish `firebase-storage.rules`. If browsers hit CORS errors on uploads, edit `cors.json` to list your frontend origin and run `gsutil cors set cors.json gs://<your-bucket>`.
- **Admin SDK:** generate a service-account key (**Project settings, Service accounts**) and supply it as `FIREBASE_ADMIN_SDK` (one-line JSON) or `FIREBASE_ADMIN_SDK_PATH`.
- **API keys:** restrict the Firebase web key and the Maps key by HTTP referrer to your domains, and limit the Maps key to the Maps JavaScript and Places APIs.
- **Calendar OAuth (optional):** add `https://<your-backend-domain>/api/calendar/callback` as an authorized redirect URI. See the README's "Known limitations" first.

## 5. Post-deploy checklist

- [ ] `/api/health` responds from the backend.
- [ ] `FRONTEND_URL` on the backend matches the deployed frontend origin exactly (no trailing slash).
- [ ] Google sign-in works on the deployed domain (it is in Firebase Authorized domains).
- [ ] Creating a hive and an event works, and swiping records accept/decline.
- [ ] Gallery uploads succeed (Storage rules and CORS are set).
- [ ] Buzz replies in chat (AI credentials set), or falls back to canned replies.
