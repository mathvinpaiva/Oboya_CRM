import type { ImportContextResponse } from "../contract";

const key = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, "");

/** Auto-match an XBB owner name to an active CRM user: full name, then email local part, then full email. */
export function matchOwner(name: string, users: ImportContextResponse["users"]): string | null {
  const k = key(name);
  if (!k) return null;
  const steps = [
    (u: (typeof users)[number]) => key(u.fullName) === k,
    (u: (typeof users)[number]) => key(u.email.split("@")[0] ?? "") === k,
    (u: (typeof users)[number]) => k.includes("@") && key(u.email) === k,
  ];
  for (const step of steps) {
    const hits = users.filter(step);
    if (hits.length === 1) return hits[0].id;
  }
  return null;
}
