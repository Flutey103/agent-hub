# Auth email templates

Invite and magic-link mail is sent by Supabase Auth. The Worker only calls `inviteUserByEmail` or `signInWithOtp`. It never puts the service role key in the web app.

Both templates land on `/auth/confirm`, which calls `verifyOtp({ token_hash, type })` and then follows `next` only if that path is on the allow-list in `shared/invite-redirect.ts`.

## Hosted dashboard

In the Supabase project used by production:

1. **Authentication → URL configuration**
   - Site URL: the production origin only, for example `https://agent-hub.flutey103.workers.dev`.
   - Redirect URLs: that origin's `/auth/confirm` and `/invite/accept`, plus `http://127.0.0.1:43123` and `http://localhost:5173` for those same two paths when you are developing. Do not add a wildcard such as `https://*` or a third-party origin.
2. **Authentication → Email templates**
   - Invite user: paste `supabase/templates/invite.html` and the subject from `config.toml`.
   - Magic link: paste `supabase/templates/magic-link.html`.
3. **Authentication → SMTP**
   - Supabase's built-in SMTP is heavily rate-limited and is not for production.
   - Set a custom SMTP provider (for example Resend, Postmark, or Amazon SES) on a domain you control, with SPF and DKIM. Use a from-address on that domain.

Local `supabase start` reads `supabase/config.toml` for the same template files. The hosted project does not pick up that file until you paste the templates and save the URL settings in the dashboard.
