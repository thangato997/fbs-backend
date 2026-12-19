export function normalizeVietnamesePhone(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('+84')) {
    return `0${trimmed.slice(3)}`;
  }
  return trimmed;
}
