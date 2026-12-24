# College Grade Portal

A lightweight, responsive Excel-powered grade portal built with **React + Vite** and **Supabase** (PostgreSQL, Auth, Storage, Edge Functions), deployable to **GitHub Pages**.

## Features

- **Professor (Admin) Portal**:
  - Persistent sidebar with Dashboard, individual Class tabs, `+ Add Class`, and Settings/Students.
  - Multi-worksheet Excel import (`.xlsx`, `.xls`) with header-row selection, automatic School ID / Student Name detection, validation preview, and original file archival in private Supabase Storage.
  - Dynamic column visibility toggles per worksheet, enforced server-side.
  - Built-in **Student Activation Codes** worksheet in every class with one-click 3-column `.xlsx` export (`School ID`, `Student Name`, `One-Time Activation Code`).
  - Global student account management, password recovery (revokes existing sessions and marks `Pending Reactivation`), deactivation/reactivation, and class archiving.
- **Student Portal**:
  - One-time account activation using School ID + professor-provided activation code.
  - Subsequent login using only School ID + password (mapped internally via a deterministic identifier; students never need real email addresses).
  - Dynamic grade cards rendered exclusively from server-filtered visible columns.

---

## Setup & Deployment Instructions

### 1. Setting up Supabase

1. Create a new project in [Supabase](https://supabase.com/dashboard).
2. In **Authentication -> Providers -> Email**, keep Email enabled and disable **Allow new users to sign up** (public signups are off; student accounts are created only via the `student-activate` Edge Function after verifying an activation code).
3. Copy your **Project URL** (`VITE_SUPABASE_URL`) and **anon public key** (`VITE_SUPABASE_ANON_KEY`) from **Project Settings -> API**.

### 2. Running Database Migrations

Option A — **Supabase CLI**:
```bash
npx supabase login
npx supabase link --project-ref <your-project-ref>
npx supabase db push
```

Option B — **SQL Editor**:
- Open **SQL Editor** in the Supabase Dashboard and run the contents of [`supabase/migrations/001_init.sql`](supabase/migrations/001_init.sql).

### 3. Deploying Edge Functions

Deploy both Edge Functions using the Supabase CLI:
```bash
npx supabase functions deploy student-activate --no-verify-jwt
npx supabase functions deploy admin-actions --no-verify-jwt
```

Optional Edge Function secrets (set via `npx supabase secrets set`):
- `ALLOWED_ORIGIN`: Your GitHub Pages origin (e.g. `https://<username>.github.io`) for stricter CORS.
- `ACTIVATION_ENCRYPTION_KEY`: Optional dedicated secret for encrypting pending activation codes at rest (falls back to `SUPABASE_SERVICE_ROLE_KEY` if omitted).

### 4. Creating the Professor's Administrator Account

1. In Supabase Dashboard -> **Authentication -> Users**, click **Add user -> Create new user**, enter the professor's email and password, and check **Auto Confirm User**.
2. Copy the created user's UUID and register them as the single authorized professor in the SQL Editor:
   ```sql
   INSERT INTO public.admin_users (auth_user_id, email)
   VALUES ('<PROFESSOR_AUTH_USER_UUID>', 'professor@university.edu');
   ```
   > Only one row can ever exist in `public.admin_users` (`singleton` constraint).

### 5. Configuring Environment Variables

For local development:
```bash
cp .env.example .env
```
Fill in `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in `.env` (never add `service_role` keys to `.env` or frontend code).

### 6. Configuring GitHub Pages

1. Push this repository to GitHub (default branch `main`).
2. In your GitHub repository, open **Settings -> Pages** and set **Source** to **GitHub Actions**.
3. Open **Settings -> Secrets and variables -> Actions -> Repository secrets** and add:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
4. Push to `main` (or trigger **Actions -> Deploy to GitHub Pages**). The workflow in [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) automatically sets `VITE_BASE_PATH=/<repo-name>/` and publishes `./dist`.

### 7. Testing Locally & in Production

```bash
npm install
npm test
npm run dev
```

Verify in production:
1. Open the deployed GitHub Pages URL -> click **Professor Sign In** -> log in with the professor email/password.
2. Create a class -> upload `designinspire/Math 22P_ 1st sem 2026-27.xlsx` (or any `.xlsx`/`.xls` file) -> toggle **Show Worksheet to Students** and adjust **Column Visibility**.
3. Open the **Student Activation Codes** tab -> copy a student's code or click **Export Activation Codes**.
4. In an incognito/private browser window, open **Activate Account**, enter that student's School ID + code + new password, then sign in on **Student Sign In** and verify only their own visible grade fields appear.
