export function createDesktopActivationUrl(code: string): string {
  return `wayne://activate?code=${encodeURIComponent(code)}`;
}
