/** A path to a file as an agent writes it inline: absolute, or relative with a folder, and an extension. Windows writes its separators as backslashes. */
export const looksLikeFilePath = (text: string) => /^(?:[a-zA-Z]:[\\/]|[\/\\]|[\w.-]+[\\/])\S*\.\w+$/.test(text);

/** Whether a path is absolute on POSIX or Windows. */
export const isAbsolutePath = (path: string) => path.startsWith("/") || path.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(path);

const decodePath = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const stripLineSuffix = (path: string) => path.replace(/:\d+(?::\d+)?$/, "");

/** A local file path from a markdown link's address (`file://...`, absolute, or relative with a folder), or null for web and other links. */
export function fileLinkPath(href: string): string | null {
  if (!href) return null;
  if (/^file:/i.test(href)) {
    if (!URL.canParse(href)) return null;
    const url = new URL(href);
    if (url.hostname !== "" && url.hostname.toLowerCase() !== "localhost") return null;
    const decoded = decodePath(url.pathname);
    if (decoded.includes("\0")) return null;
    const path = stripLineSuffix(/^\/[a-zA-Z]:[\\/]/.test(decoded) ? decoded.slice(1) : decoded);
    if (!path || path === "/" || /^[a-zA-Z]:[\\/]?$/.test(path)) return null;
    return path;
  }
  const withoutFragment = href.replace(/[?#].*$/, "");
  if (!withoutFragment || withoutFragment.startsWith("//") || /^[a-zA-Z][a-zA-Z0-9+.-]+:/.test(withoutFragment)) return null;
  const decoded = decodePath(withoutFragment);
  if (decoded.includes("\0") || decoded.startsWith("//")) return null;
  const path = stripLineSuffix(decoded);
  return /^(?:[a-zA-Z]:[\\/]|\/(?!\/)|[\w.-]+[\\/]).*\.\w+$/.test(path) ? path : null;
}
