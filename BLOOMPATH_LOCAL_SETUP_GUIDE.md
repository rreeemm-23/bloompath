# BloomPath local Supabase setup

## Current status

The local Supabase stack has **not** been started. This Windows 10 Home machine
does not have WSL or Docker Desktop installed, and the current account is not
an administrator. The Supabase CLI is available through `npx` (version 3.5.0).
No production connection or database operation was made.

There is a second blocker: the first BloomPath migration assumes the existing
`profiles`, `students`, `student_access`, `progress`, and `invite_codes` tables
already exist. The repository has no verified baseline migration that creates
those tables, and the production table names alone do not specify their exact
columns, keys, or constraints. A brand-new local database cannot safely run
the current chain until a reviewed, schema-matched local baseline is available.
Do not invent one or copy production data into a demo database.

## Install Windows prerequisites

These are system-level changes and require a Windows administrator and a
restart. Ask the machine owner/administrator to perform them:

1. Open **Windows Terminal (Admin)** or **PowerShell (Admin)** and run:

   ```powershell
   wsl --install -d Ubuntu
   ```

2. Restart Windows if requested. Open Ubuntu from the Start menu and complete
   its first-run username/password setup. Then verify WSL 2:

   ```powershell
   wsl --set-default-version 2
   wsl --status
   wsl --list --verbose
   ```

   Ubuntu should show version `2`. If virtualization is disabled, enable
   Intel VT-x/AMD SVM in the computer's UEFI settings.

3. Install Docker Desktop from Docker's official website or with:

   ```powershell
   winget install --exact --id Docker.DockerDesktop
   ```

   Open Docker Desktop, accept its terms, enable the WSL 2 engine, and wait
   until Docker reports that it is running.

4. Verify the tools:

   ```powershell
   docker version
   docker info
   wsl --list --verbose
   ```

## Prepare a safe local database

1. Obtain or prepare a **disposable local-only schema baseline** for the five
   existing tables. It must match all columns checked by
   `supabase/migrations/20260404000000_bloompath_schema.sql`, as well as the
   relevant primary keys and Auth relationships. Use a sanitized schema-only
   source from a reviewed non-production environment. Do not copy users,
   passwords, students, parent links, or progress.
2. Stop if that baseline is unavailable or differs from the migration's
   preflight. The current repository does not contain enough information to
   reconstruct it accurately.
3. Once the baseline has been reviewed and the local stack is running, start
   Supabase from the repository root:

   ```powershell
   npx --yes supabase@latest start
   npx --yes supabase@latest status
   ```

4. Apply migrations **only to the local database** after the baseline is
   available. `db reset` is destructive to its target; the CLI targets local by
   default. Never include `--remote` or `--linked`:

   ```powershell
   npx --yes supabase@latest db reset
   ```

   This resets local data. It does not repair production history. Do not use
   `db push`, `migration repair`, or a remote flag for this test.
5. If any migration fails, stop and investigate the exact error. Do not delete
   constraints, disable RLS, or alter the migration chain to make a local run
   appear successful.

## Point BloomPath at local Supabase

1. Get the local API URL and keys:

   ```powershell
   npx --yes supabase@latest status -o env
   ```

2. Create or edit the ignored root `.env.local` using the local API URL
   (`http://127.0.0.1:54321`) and the local publishable/anon key:

   ```dotenv
   VITE_SUPABASE_URL=http://127.0.0.1:54321
   VITE_SUPABASE_PUBLISHABLE_KEY=LOCAL_ANON_OR_PUBLISHABLE_KEY
   ```

   Do not overwrite an existing `.env.local` without checking it first. Never
   put a service-role key, secret key, password, or database URL in a `VITE_`
   variable. The local Supabase configuration disables email confirmation for
   local demo accounts only.

3. Start the website:

   ```powershell
   npm run dev
   ```

   Confirm the browser address is the Vite localhost URL and that its API
   requests go only to `127.0.0.1:54321`.

4. To test parent-account creation, serve the Edge Function locally and put
   its local-only server secrets in an ignored file under `supabase/`. Use the
   local service-role key printed by the local CLI only for the function
   runtime; never expose it to browser code.

## Stop local services

When finished, stop Vite with `Ctrl+C`, then run:

```powershell
npx --yes supabase@latest stop
```

Stopping the local stack does not alter production. Keep local test accounts
and data separate from any hosted project.
