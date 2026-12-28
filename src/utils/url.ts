/**
 * التحقق من سلامة روابط الصور لتجنب مخططات غير آمنة مثل javascript: أو data:text/html
 */
export function sanitizeImageUrl(url: unknown, fallback = ''): string {
  if (typeof url !== 'string') return fallback;
  const trimmed = url.trim();
  if (!trimmed) return fallback;
  if (trimmed.startsWith('/')) {
    // منع الروابط البروتوكولية النسبية //evil.com
    return trimmed.startsWith('//') ? fallback : trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return fallback;
  } catch {
    return fallback;
  }
}
