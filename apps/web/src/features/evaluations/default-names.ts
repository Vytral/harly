// The criteria Harly derives from the job fields are stored with these English
// names, which drafts, published versions and their hashes keep. Only what is
// shown is translated.
const DERIVED = {
  Experience: { key: "experience", type: /^experience_/ },
  Education: { key: "education", type: /^education$/ },
} as const;

export function criterionName(
  criterion: { label: string; type?: string },
  t: (key: "experience" | "education") => string,
): string {
  const derived = Object.hasOwn(DERIVED, criterion.label) ? DERIVED[criterion.label as keyof typeof DERIVED] : null;
  return derived && (criterion.type === undefined || derived.type.test(criterion.type)) ? t(derived.key) : criterion.label;
}
