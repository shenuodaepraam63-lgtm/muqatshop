# Fawry Reference payment integration

## Required Vercel server environment
- `FAWRY_REFERENCE_ENABLED=false` until merchant onboarding and staging verification are complete.
- `FAWRY_MERCHANT_CODE` — merchant code issued by Fawry.
- `FAWRY_SECURE_KEY` — secret signing key; server-only, never use a `NEXT_PUBLIC_` prefix.
- `FAWRY_ENV=staging` initially; use `production` only after Fawry approves the live integration.
- `NEXT_PUBLIC_FAWRY_REFERENCE_ENABLED=false` until the merchant account and database migration are ready.

## Callback URL
Register `https://<store-domain>/api/webhooks/fawry` with Fawry for Server-to-Server Notification V2 during merchant onboarding. The callback URL is registered at account setup, not per transaction.

## Database
Apply `supabase/migrations/20261209000100_fawry_reference_payments.sql` before enabling the feature. The payment tables have RLS enabled and no browser policies; server routes use the service-role client.

## Safety
The browser success URL is not proof of payment. Only a valid signed Server-to-Server Notification V2 updates payment state. Test in staging first. Do not automatically restock expired or failed orders until a transactional stock-release workflow has been added and tested.
