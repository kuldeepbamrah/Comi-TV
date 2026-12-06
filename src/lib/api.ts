const rawBase = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');

export function apiUrl(path: string): string {
  if (!rawBase) return path;
  return path.startsWith('/') ? `${rawBase}${path}` : `${rawBase}/${path}`;
}

export function resolveMediaUrl(url: string | undefined): string {
  if (!url) return '';
  if (rawBase && url.startsWith('/api/')) {
    return `${rawBase}${url}`;
  }
  return url;
}
