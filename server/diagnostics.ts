import fs from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';
import type { CatalogResponse, DiagnosticEntry, MediaItem } from '../src/types.ts';
import {
  CATALOG_SEED_FILE,
  CATALOG_SNAPSHOT_FILE,
  IMPORTED_WS_FILE,
  LOG_DIR,
  LOG_FILE,
  MAX_LOG_BYTES,
  POSTER_CACHE_FILE,
} from './config.ts';

export function collectHtmlDiagnostics(html: string): {
  selectorCounts: Record<string, number>;
  domHints: string[];
} {
  if (!html) {
    return { selectorCounts: {}, domHints: ['empty_html'] };
  }

  const $ = cheerio.load(html);
  const selectorsToCheck = [
    'ul.carousel__content',
    'li.carousel__item',
    'li.serial-item',
    '.grid-thumb .item',
    '.shows-box',
    '#oneclick-episode option',
    '.flash_link',
    '.serial-main-data',
    '#single_player iframe',
    'video',
  ];

  const selectorCounts: Record<string, number> = {};
  for (const sel of selectorsToCheck) {
    selectorCounts[sel] = $(sel).length;
  }

  const domHints: string[] = [];
  const pageTitle = $('title').text().replace(/\s+/g, ' ').trim();
  if (pageTitle) domHints.push(`title: ${pageTitle.slice(0, 80)}`);

  const classSet = new Set<string>();
  $('main section, main div[class], .mainContainer div[class], .content-block')
    .slice(0, 40)
    .each((_, el) => {
      const cls = ($(el).attr('class') || '').trim();
      if (cls && !/ads|timer|notify/i.test(cls)) {
        classSet.add(cls.split(/\s+/).slice(0, 3).join('.'));
      }
    });
  if (classSet.size > 0) {
    domHints.push(`classes: ${Array.from(classSet).slice(0, 12).join(', ')}`);
  }

  const redirectMatches = html.match(/myRedirect\([^)]+\)/gi);
  if (redirectMatches?.length) {
    domHints.push(`myRedirect_calls: ${redirectMatches.slice(0, 3).join(' | ').slice(0, 180)}`);
  }

  const decodeMatch = html.match(/var\s+k\s*=\s*["'][^"']+["']|decodeUrl\(/gi);
  if (decodeMatch?.length) {
    domHints.push(`player_decoder_tokens: ${decodeMatch.slice(0, 4).join(', ')}`);
  }

  const iframeSrcs = $('iframe[src]')
    .toArray()
    .map((el) => $(el).attr('src') || '')
    .filter((s) => s && !/reyeshehad|acscdn|doubleclick/i.test(s))
    .slice(0, 4);
  if (iframeSrcs.length > 0) {
    domHints.push(`iframes: ${iframeSrcs.join(', ').slice(0, 180)}`);
  }

  return { selectorCounts, domHints };
}

export function recordDiagnostic(entry: Omit<DiagnosticEntry, 'timestamp'>): void {
  try {
    if (!LOG_FILE.startsWith(LOG_DIR + path.sep)) return;
    if (!fs.existsSync(LOG_DIR)) {
      fs.mkdirSync(LOG_DIR, { recursive: true });
    }
    if (fs.existsSync(LOG_FILE)) {
      const stat = fs.statSync(LOG_FILE);
      if (stat.size > MAX_LOG_BYTES) {
        const existing = fs.readFileSync(LOG_FILE, 'utf8').split('\n').filter(Boolean);
        const kept = existing.slice(-80).join('\n') + '\n';
        fs.writeFileSync(LOG_FILE, kept, 'utf8');
      }
    }
    const fullEntry: DiagnosticEntry = {
      timestamp: new Date().toISOString(),
      ...entry,
    };
    fs.appendFileSync(LOG_FILE, JSON.stringify(fullEntry) + '\n', 'utf8');
  } catch {
    // Non-fatal logging failure
  }
}

export function readDiagnosticEntries(): DiagnosticEntry[] {
  try {
    if (!LOG_FILE.startsWith(LOG_DIR + path.sep) || !fs.existsSync(LOG_FILE)) {
      return [];
    }
    const raw = fs.readFileSync(LOG_FILE, 'utf8');
    const lines = raw.split('\n').filter((line) => line.trim().length > 0);
    const parsed: DiagnosticEntry[] = [];
    for (const line of lines.slice(-100)) {
      try {
        parsed.push(JSON.parse(line) as DiagnosticEntry);
      } catch {
        // Ignore malformed lines
      }
    }
    return parsed.reverse();
  } catch {
    return [];
  }
}

export function clearDiagnosticsLog(): boolean {
  if (LOG_FILE.startsWith(LOG_DIR + path.sep) && fs.existsSync(LOG_FILE)) {
    fs.writeFileSync(LOG_FILE, '', 'utf8');
  }
  return true;
}

export function loadImportedWebSeries(): MediaItem[] {
  try {
    if (!IMPORTED_WS_FILE.startsWith(LOG_DIR + path.sep) || !fs.existsSync(IMPORTED_WS_FILE)) {
      return [];
    }
    const raw = fs.readFileSync(IMPORTED_WS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as MediaItem[]) : [];
  } catch {
    return [];
  }
}

export function saveImportedWebSeries(items: MediaItem[]): void {
  try {
    if (!IMPORTED_WS_FILE.startsWith(LOG_DIR + path.sep)) return;
    if (!fs.existsSync(LOG_DIR)) {
      fs.mkdirSync(LOG_DIR, { recursive: true });
    }
    fs.writeFileSync(IMPORTED_WS_FILE, JSON.stringify(items), 'utf8');
  } catch {
    // Non-fatal persistence failure
  }
}

export function loadCatalogSnapshot(): CatalogResponse | null {
  const candidates = [
    { file: CATALOG_SNAPSHOT_FILE, baseDir: LOG_DIR },
    { file: CATALOG_SEED_FILE, baseDir: path.dirname(CATALOG_SEED_FILE) },
  ];
  for (const { file, baseDir } of candidates) {
    try {
      if (!file.startsWith(baseDir + path.sep) || !fs.existsSync(file)) {
        continue;
      }
      const raw = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(raw) as CatalogResponse;
      if (parsed && Array.isArray(parsed.shows) && Array.isArray(parsed.movies)) {
        return parsed;
      }
    } catch {
      // Try next fallback
    }
  }
  return null;
}

export function saveCatalogSnapshot(catalog: CatalogResponse): void {
  try {
    if (!CATALOG_SNAPSHOT_FILE.startsWith(LOG_DIR + path.sep)) return;
    if (!fs.existsSync(LOG_DIR)) {
      fs.mkdirSync(LOG_DIR, { recursive: true });
    }
    fs.writeFileSync(CATALOG_SNAPSHOT_FILE, JSON.stringify(catalog), 'utf8');
  } catch {
    // Non-fatal persistence failure
  }
}

export function loadPosterCache(): Record<string, string> {
  try {
    if (!POSTER_CACHE_FILE.startsWith(LOG_DIR + path.sep) || !fs.existsSync(POSTER_CACHE_FILE)) {
      return {};
    }
    const raw = fs.readFileSync(POSTER_CACHE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function savePosterCache(map: Record<string, string>): void {
  try {
    if (!POSTER_CACHE_FILE.startsWith(LOG_DIR + path.sep)) return;
    if (!fs.existsSync(LOG_DIR)) {
      fs.mkdirSync(LOG_DIR, { recursive: true });
    }
    fs.writeFileSync(POSTER_CACHE_FILE, JSON.stringify(map), 'utf8');
  } catch {
    // Non-fatal persistence failure
  }
}
