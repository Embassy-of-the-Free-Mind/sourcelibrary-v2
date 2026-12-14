import { permanentRedirect } from 'next/navigation';

/** The work record moved to /admin/lauras-work; keep old links working. */
export default function LauraWorkRedirect() {
  permanentRedirect('/admin/lauras-work');
}
