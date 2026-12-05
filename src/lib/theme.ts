export type Theme = "dark" | "light";

const STORAGE_KEY = "cameocut5-theme";

export function getInitialTheme(): Theme {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(STORAGE_KEY);
  } catch {
    // storage blocked: use the default
  }
  if (stored === "dark" || stored === "light") return stored;
  return "dark"; // app default, regardless of OS preference
}

export function applyTheme(theme: Theme) {
  document.documentElement.setAttribute("data-theme", theme);
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // storage blocked: the choice just isn't remembered
  }
}
