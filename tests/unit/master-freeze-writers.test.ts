import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
// @ts-expect-error untyped .mjs
import { findUnguardedMasterWriters } from '../../scripts/audit/master-freeze-writers.mjs';

describe('every page-master writer loads the freeze guard (v2#4406)', () => {
  it('no script writes a master-shaped key without importing master-freeze, r2-key, storage or display-image', () => {
    expect(findUnguardedMasterWriters()).toEqual([]);
  });

  it('flags an unguarded writer and passes a guarded or waived one (the check can fail)', () => {
    const d = mkdtempSync(path.join(tmpdir(), 'mfw-'));
    execFileSync('git', ['init', '-q'], { cwd: d });
    mkdirSync(path.join(d, 'scripts', 'maintenance'), { recursive: true });
    const w = (f: string, s: string) => writeFileSync(path.join(d, 'scripts', 'maintenance', f), s);
    const body = "await s3.send(new PutObjectCommand({ Bucket: b, Key: `archived/${book}/${n}.jpg`, Body: buf }));\n";
    w('bad.mjs', "import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';\n" + body);
    w('full.mjs', "import { PutObjectCommand } from '@aws-sdk/client-s3';\nconst k = `pages/${id}/0001-full.jpg`;\nnew PutObjectCommand({ Key: k });\n");
    w('good.mjs', "import { validateR2Key } from '../lib/r2-key.mjs';\nimport { PutObjectCommand } from '@aws-sdk/client-s3';\n" + body);
    w('waived.mjs', "// master-freeze-ok: reads only\nimport { PutObjectCommand } from '@aws-sdk/client-s3';\n" + body);
    w('artwork.mjs', "import { PutObjectCommand } from '@aws-sdk/client-s3';\nnew PutObjectCommand({ Key: `artwork/${slug}-full.jpg` });\n");
    execFileSync('git', ['add', '-A'], { cwd: d });
    expect(findUnguardedMasterWriters(d).sort()).toEqual(['scripts/maintenance/bad.mjs', 'scripts/maintenance/full.mjs']);
  });
});
