# USTC id maps for the census dataset (#882)

Inputs to `scripts/eval/export-census-dataset.mjs`. IDs only: no USTC titles, authors, imprints or classes.

- `latin-ustc-sns.json`: for each Latin n=1,000 sample key (#2684), the USTC numbers of every edition in its work cluster.
  Read from Supabase `ustc_editions` by `work_cluster_id` on 2026-11-24: 1,000 works, 1,739 editions, none without a number.
- `vernacular-ustc-ids.jsonl.gz`: for each vernacular sample key (#783), the phase-11 work index and its editions' USTC
  numbers, from the #7751 work graphs #783 drew from (`work-graph-<lang>.jsonl`). Newspaper works have no USTC numbers;
  their USTC record ids were recovered by exact title and year where the match was unique (`ustc_ids_source`), and
  263 stay unresolved (`ustc_ids_unresolved`). Built by job census-783-export-882 on main (see #882).
- `latin-832-ustc-sns.json`: for each #832 Latin sample key (PR #955), the USTC numbers of every edition in its work
  cluster, read from Supabase `ustc_editions` by `work_cluster_id` on 2026-11-25: 2,000 works, 2,912 editions, none
  without a number (21 clusters now hold a different number of editions than the frame's `n_editions`).
- `vernacular-832-ustc-ids.jsonl.gz`: for each #832 vernacular sample key, the phase-11 work index and its editions'
  USTC numbers, from the #7751 work graphs (`inputs-7751/work-graph-<lang>.jsonl` in R2
  `cold/main/root__inputs-7797-2026-11-23.tar.zst`): 1,000 works, 1,451 numbers, all non-issue works with at least one.
  Author, first year and edition count agree with the #832 frame for 998 of 1,000 works (GES0108: one number for two
  frame editions; GES0230: the graph has no author).
