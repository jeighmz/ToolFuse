const SECRET_PATTERNS: readonly RegExp[] = [
  /(?:sk|rk)_(?:test|live)_[A-Za-z0-9]{8,}/,
  /xox[baprs]-[A-Za-z0-9-]{8,}/,
  /AKIA[0-9A-Z]{16}/,
  /ghp_[A-Za-z0-9]{20,}/,
  /(?:ya29\.|GOCSPX-|1\/\/)[\w.-]{16,}/,
  /-----BEGIN [A-Z ]+PRIVATE KEY-----/,
  /(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^:\s'"]+:[^@\s'"]+@/i,
];

/** True when a string looks like a live secret rather than a field name. */
export function containsSecretLike(value: string): boolean {
  return SECRET_PATTERNS.some((pattern) => pattern.test(value));
}
