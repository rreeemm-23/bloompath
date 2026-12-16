# Bloom Buddy AI handover

## Integration status

The student chat UI and Supabase Edge Function are implemented locally but not deployed or live-tested. The function calls OpenAI from the server; the browser never receives the OpenAI key. A request checks the student practice capability and rate limit, limits messages to six short turns, rejects common private details, moderates input and generated output, and does not write chat text to the database. Generation requests set `store: false`. The function fails closed unless its required environment is present.

The default model is `gpt-6.3-astra`, overridable with `OPENAI_MODEL`. Confirm model availability and pricing for the intended OpenAI API account before enabling it. OpenAI API billing is separate from a ChatGPT plan. See the [OpenAI models catalog](https://developers.openai.com/api/docs/models) and [Responses API quickstart](https://developers.openai.com/api/docs/quickstart).

## Child privacy gate

This is an app for children. Do not enable live AI until the organization has verified in the OpenAI account that Zero Data Retention is enabled and the intended API/project is covered. Set `OPENAI_ZERO_DATA_RETENTION_CONFIRMED=true` only after that verification; the variable is an operator attestation, not a technical check of the provider account. `store: false` alone is not a substitute. Review current [under-18 API guidance](https://developers.openai.com/api/docs/guides/safety-checks/under-18-api-guidance), [moderation documentation](https://developers.openai.com/api/docs/guides/moderation), and applicable privacy/consent requirements before deployment.

## Required Edge Function secrets/configuration

Configure these only in the local Supabase secrets store or the intended Edge Function secrets manager:

- `OPENAI_API_KEY`: server-side API key for the selected OpenAI project.
- `OPENAI_ZERO_DATA_RETENTION_CONFIRMED=true`: set only after account-level verification above.
- `APP_ORIGIN`: exact deployed BloomPath origin, including scheme and port, with no trailing slash. Use the local Vite origin for local testing.
- `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`: Supabase URL and public client key used by the function's capability-validated RPC client. Supabase normally supplies URL/key environment values in Edge Functions; verify availability in the target runtime.
- Optional `OPENAI_MODEL`: model ID confirmed for the API project.

Never use a `VITE_` prefix for secrets. Do not paste keys into source, screenshots, tickets, or handover documents. Deploy only after the latest reviewed migrations are present in the target environment and verify CORS, request limits, moderation fallback, quota, and error behavior. Do not use real children's personal details in test prompts.

## Function behavior and limits

- CORS allows only exact `APP_ORIGIN` matches. `verify_jwt=false` is intentional because student practice sessions use a scoped bearer capability validated through Supabase RPCs. Validate the SQL function grants and RLS in staging.
- The client sends only the selected activity ID and a short recent conversation. The function supplies the activity title itself, applies a restrictive system instruction, and asks for brief, learning-only help.
- Input/output moderation errors fail closed. Flagged distress/violence categories return a trusted-adult direction; other flagged input is redirected to learning. This is not emergency response or human monitoring.
- Quota is 20 requests per practice capability per rolling hour and 60 per student per UTC day. The database tracks only token hashes and counts.
- Regex checks catch common private details but cannot reliably detect every form of personal information. Do not claim that they guarantee privacy.
- Browser transcript is temporary UI state; it is not stored in Supabase. Provider retention is controlled by account configuration and must be independently confirmed.

## Test state

Automated tests cover UI and local contracts; no live OpenAI request, Edge deployment, Supabase migration, moderation call, or account privacy setting was tested for this delivery. Do not tell users that AI is live until the disposable/staging checks in [BLOOMPATH_DEMO_GUIDE.md](./BLOOMPATH_DEMO_GUIDE.md) pass and this handover is updated with evidence.
