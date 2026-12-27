export async function copyTextWithFallback(
  text: string,
  fallbackInput?: HTMLInputElement | null,
): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback.
  }
  if (fallbackInput) {
    fallbackInput.focus();
    fallbackInput.select();
    if (typeof document.execCommand === 'function') {
      return document.execCommand('copy');
    }
  }
  return false;
}
