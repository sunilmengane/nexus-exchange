-- P22-01-T2 · 09 §0.7–0.8 · 08 §2
-- Queues (pgmq), scheduled jobs (pg_cron), HTTP from SQL (pg_net), secrets (Vault), hashing (pgcrypto).
-- Schemas follow Supabase's documented placement; `if not exists` because some come preinstalled.
create extension if not exists pgcrypto with schema extensions;
create extension if not exists supabase_vault with schema vault;
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pgmq;
