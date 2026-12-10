---
"@loomwright/cli": patch
---

`doctor` warns when an extra gate or generated contract runs `prisma generate` without `--sql` in a repo whose schema enables `typedSql` and whose outputs cover the generated `sql/` directory.
