# TRAKMOTION AI CRM (Step 2B)
- `index.html` is the whole app. Open it from GitHub Pages / Firebase Hosting. On first open it asks once for the Firebase web config (public identifiers, not secrets).
- `firestore.rules` + `rules.test.js`: Firestore rules and emulator tests (run by GitHub Actions: Actions tab > Firestore rules tests).
- First Super Admin: sign up in the app, then in Firestore `users/<uid>` set `active: true`, `role: "superadmin"`, `teamId: "main"`.
- Roles: only Super Admin changes roles; Admin activates users and sets team; Manager sees own team (`teamId`); Employee sees own records.
- Not built yet: opportunities, multiple pipelines, cadence engine, Gemini, WhatsApp, background scheduler (needs Blaze).
