/** Optional device-local UI preferences must never block a usable workspace. */
export function readBrowserPreference(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function saveBrowserPreference(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage may be completely blocked or full. React state remains usable.
  }
}

export function storedLanguage(): string {
  const value = readBrowserPreference("luminol-language");
  return value === "en" || value === "fr" || value === "ar" ? value : "fr";
}

export function storedTheme(): string {
  return readBrowserPreference("luminol-theme") === "dark" ? "dark" : "light";
}
