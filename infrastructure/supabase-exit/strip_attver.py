"""Drop stale pg_attver settings from a Supabase plain dump, so it restores into a fresh server (v3 #2227). stdin → stdout."""
import re, sys
t = sys.stdin.read()
t, n = re.subn(r"ALTER (?:FOREIGN )?(?:TABLE|VIEW|INDEX)[^;]*?SET \(\s*pg_attver='?\d+'?\s*\);", "", t)
print("stripped", n, "left", t.count("pg_attver"), file=sys.stderr)
sys.stdout.write(t)
