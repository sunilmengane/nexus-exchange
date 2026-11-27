# supabase/

Local stack config, migrations, seed and pgTAP tests (docs/specs/08 §3, 09 §0).

- `config.toml`: created by `supabase init` in the W1 scaffold (not yet present).
- `migrations/`: the ONLY way to change schema. Create with `supabase migration new <name>`. Never edit a merged migration.
- `seed.sql`: fake data only.
- `tests/`: pgTAP tests (RLS, invariants, constraints).
