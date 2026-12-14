# Leaving Supabase: archive a project and prove it restores (v3 #2227)

`archive-project.sh` reads one Supabase project and changes nothing there. It:

1. counts every row in every table, dumps every schema (custom format and plain SQL), and downloads every stored
   file with a size and md5 check;
2. restores the dump into a scratch Postgres that has no network, and compares row counts table by table;
3. encrypts the result with [age](https://github.com/FiloSottile/age) to the recipient file you give it, and removes
   the plaintext, also when it fails.

It ends with `PASS` and two hashes, or exits non-zero. Needs docker, `psql`, `node` and `age`.

```
PGURL=<session port 5432 URL> SB_URL=https://<ref>.supabase.co SB_KEY=<service key> \
  bash infrastructure/supabase-exit/archive-project.sh <name> <work-dir> <recipient.pub> <out-dir>
```

- `source-library` also needs `PRE_SQL=infrastructure/postgres-selfhost/restore/pre-fixups.sql`; without it
  `bph_works` and its rows are lost in the restore.
- The recipient is an ssh public key whose private half is on the laptop, so a box cannot read its own archives.
  **Decrypt one on the laptop before any project is deleted** (`age -d -i ~/.ssh/id_ed25519 <file>`).
- A project that is being written to during the dump can fail the count comparison. Run it again.
