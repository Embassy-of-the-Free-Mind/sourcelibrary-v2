import type { ExportGrade } from '@/lib/provenance-grade';
/** Dataset licensing tier definitions */

export type DatasetTier = 'explorer' | 'language' | 'domain' | 'full' | 'enterprise';

export interface DatasetTierConfig {
  name: string;
  description: string;
  monthlyPrice: number; // cents
  annualPrice: number; // cents
  pagesPerDay: number; // 0 = unlimited
  requestsPerMinute: number;
  scope: 'sample' | 'language' | 'domain' | 'full';
  /** Stripe price IDs — set after creating products in Stripe */
  stripePriceMonthly?: string;
  stripePriceAnnual?: string;
}

export const DATASET_TIERS: Record<DatasetTier, DatasetTierConfig> = {
  explorer: {
    name: 'Explorer',
    description: 'Free keyed tier: 2,000 pages/day, any language',
    monthlyPrice: 0,
    annualPrice: 0,
    // A key must be an UPGRADE over staying anonymous (#4366): anon gets 500
    // pages/day and a signed-in session 1,000, so the free key sits above both.
    // The old 100/10 made getting a key a downgrade — exactly backwards.
    pagesPerDay: 2000,
    requestsPerMinute: 60,
    scope: 'sample',
  },
  language: {
    name: 'Single Language',
    description: 'Full access to one language corpus with parallel translations',
    monthlyPrice: 49900, // $499
    annualPrice: 499000, // $4,990
    pagesPerDay: 0,
    requestsPerMinute: 60,
    scope: 'language',
  },
  domain: {
    name: 'Domain Bundle',
    description: 'Full access to one taxonomy cluster and all sub-clusters',
    monthlyPrice: 149900, // $1,499
    annualPrice: 1499000, // $14,990
    pagesPerDay: 0,
    requestsPerMinute: 120,
    scope: 'domain',
  },
  full: {
    name: 'Full Collection',
    description: 'All languages, all domains, all modalities',
    monthlyPrice: 499900, // $4,999
    annualPrice: 4999000, // $49,990
    pagesPerDay: 0,
    requestsPerMinute: 300,
    scope: 'full',
  },
  enterprise: {
    name: 'Enterprise',
    description: 'Exclusive access windows, Parquet dumps, SLA, stewardship reports',
    monthlyPrice: 0, // custom
    annualPrice: 0,
    pagesPerDay: 0,
    requestsPerMinute: 1000,
    scope: 'full',
  },
};

export interface ApiKeyDoc {
  _id?: any;
  key_hash: string;
  key_prefix: string;
  user_id: string;
  name: string;
  tier: DatasetTier;
  permissions: {
    languages: string[] | '*';
    clusters: string[] | '*';
    /**
     * Collection slugs this key's page allowance covers (#828). Absent = every
     * live book. Present = only books tagged with one of these; an empty list
     * covers nothing. Checked wherever text pages are charged, see keyScopeRefusal.
     */
    collections?: string[];
    /** Serve images without VISIBLE provenance marks (?clean=1 on the image
     *  proxy). Implied by full-scope tiers WITH a Stripe subscription;
     *  admin-grantable on any key (offline-paid contracts only).
     *  Invisible marks (EXIF, keyed watermark) stay regardless — see
     *  src/lib/image-marks.ts. */
    clean_images?: boolean;
  };
  rate_limit: {
    requests_per_minute: number;
    pages_per_day: number;
  };
  /** 'suspended' is set by us (scripts/maintenance/suspend-api-keys.mjs): the key is refused and its
   *  account cannot make a new free key. 'revoked' is the holder's own act and can be replaced. */
  status: 'active' | 'revoked' | 'expired' | 'suspended';
  suspended_at?: Date;
  /** Why, in a sentence, with the issue number. The holder can read it: GET /api/dataset/v1/keys
   *  returns the key's whole record (minus the hash) to its own account. Write it for their eyes. */
  suspended_reason?: string;
  /** What the key was granted for, in a sentence (hand-made keys, #828). */
  purpose?: string;
  /** Who to write to about this key: an address or a name. Never served to the holder's callers. */
  contact?: string;
  stripe_subscription_id?: string;
  /** The terms version the holder agreed to (src/lib/partner-terms-version.ts). Absent on keys issued before 2026-11-04 and on admin-issued keys. */
  terms_version?: string;
  terms_accepted_at?: Date;
  created_at: Date;
  last_used_at: Date | null;
  expires_at: Date | null;
}

export interface DatasetAccessLog {
  api_key_id: any;
  user_id: string;
  timestamp: Date;
  endpoint: string;
  filters: Record<string, any>;
  records_returned: number;
  book_ids: string[];
  format: 'jsonl' | 'json';
  /** Anonymized (last octet zeroed) by logAccess before storage — never a full IP. */
  ip_address: string;
}

/** Shape of a single record in the JSONL output */
export interface DatasetPageRecord {
  book_id: string;
  page_number: number;
  language: string;
  original_text: string | null;
  english_translation: string | null;
  book_title: string;
  author: string;
  year: number | null;
  cluster: string | null;
  subcluster: string | null;
  source_url: string;
  /**
   * How well we know what wrote each text field (sourcelibrary-v3 #201), graded on read by
   * src/lib/provenance-grade.ts. A field appears only when the row carries its text.
   */
  provenance_grade: { ocr?: ExportGrade; translation?: ExportGrade };
}
