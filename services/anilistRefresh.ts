/*
 * Project: MediaTracker AI
 * Copyright (C) 2026 Victor Ramones
 * Licensed under the GNU General Public License v3.0
 */
import type { AIWorkData, AniListMediaStatus, AniListSeason, MediaItem, UserTrackingData } from '../types';
import { ANILIST_STATUS_LABEL } from './anilistLabels';
import {
  applyAiringSnapshots,
  applyMatchResult,
  fetchAiringSnapshots,
  resolveAniListMatch,
  resolveAniListScope,
} from './anilistService';
import type { AiringDetails } from './anilistService';
import { applySeasonCountChange } from './mediaItemOperations';

export interface AniListRefresh {
  /** Only the fields the AniList snapshot owns, compared against current values. */
  updatedData: Partial<AIWorkData>;
  /**
   * Tracking fields the refresh may also own. Present only for a single-entry
   * item: with several tracked seasons, one AniList entry cannot say which
   * season the current progress belongs to.
   */
  updatedTracking?: Partial<UserTrackingData>;
  hasChanges: boolean;
}

const sameText = (a: string | undefined, b: string | undefined): boolean =>
  (a ?? '').trim() === (b ?? '').trim();

const sameList = (a: string[] | undefined, b: string[] | undefined): boolean => {
  const left = Array.isArray(a) ? a : [];
  const right = Array.isArray(b) ? b : [];
  return left.length === right.length && left.every((value, index) => sameText(value, right[index]));
};

/**
 * "12 episodios", "179 Capítulos", "13 Caps", "5/? episodios (En emisión)":
 * one number (or aired/total), one unit, one line.
 */
const SIMPLE_COUNT_PATTERN =
  /^[ \t]*(\d+)(?:[ \t]*\/[ \t]*(\d+|\?))?[ \t]+(episodios?|caps?|capítulos?)(?:[ \t]*\((en emisión|en pausa|cancelada)\))?[ \t]*\.?[ \t]*$/i;

/** Payload of one season row: "12 Caps", "3/12 Caps (En emisión)", "5/? Caps", "? Caps". */
const COUNT_BODY_PATTERN =
  /^[ \t]*(?:\d+(?:[ \t]*\/[ \t]*(?:\d+|\?))?|\?)[ \t]*(?:episodios?|caps?|capítulos?)(?:[ \t]*\((?:en emisión|en pausa|cancelada)\))?[ \t]*\.?[ \t]*$/i;

/** "- Temporada 1: 12 Caps" or "- Temporada 2: 3/12 Caps (En emisión)". */
const SEASON_ROW_PATTERN = /^(\s*-?\s*temporada\s+)(\d+)(\s*:\s*)(.+?)\s*$/i;

/** "1 Temporadas", "2 Temporada:", "3 Temporadas:": the header the app writes. */
const SEASON_HEADER_PATTERN = /^[ \t]*(\d+)[ \t]+temporadas?[ \t]*:?[ \t]*$/i;

/**
 * One-line season summary written by the older prompts and the data model:
 * "3 Temporadas, 64 Caps", "1 Temporada · 12 Caps", "1 Temporada: 12 Caps",
 * "1 Temporada de 12 episodios".
 */
const SEASON_SUMMARY_PATTERN =
  /^[ \t]*(\d+)[ \t]+temporadas?[ \t]*(?:[,;·•\-–—:\/]+|[ \t]+(?:de|con)[ \t]+)[ \t]*\d+(?:[ \t]*\/[ \t]*(?:\d+|\?))?[ \t]*(?:episodios?|caps?|capítulos?)(?:[ \t]*\((?:en emisión|en pausa|cancelada)\))?[ \t]*\.?[ \t]*$/i;

/** Prefix of a summary line: the season count and its separator. */
const SEASON_SUMMARY_PREFIX_PATTERN =
  /^([ \t]*\d+[ \t]+temporadas?[ \t]*(?:[,;·•\-–—:\/]+|[ \t]+(?:de|con)[ \t]+)[ \t]*)/i;

/**
 * Parenthesized one-season variant some prompts produced:
 * "1 Temporada (12 episodios)" and "1 Temporada (4/12 Caps) (En emisión)".
 */
const SEASON_PAREN_PATTERN =
  /^([ \t]*)(\d+)([ \t]+temporadas?[ \t]*\([ \t]*)(\d+(?:[ \t]*\/[ \t]*(?:\d+|\?))?[ \t]*(?:episodios?|caps?|capítulos?))([ \t]*\)[ \t]*)(?:[ \t]*\((?:en emisión|en pausa|cancelada)\))?[ \t]*$/i;

/** Old templates appended lines such as "1 Película ('Mugen Train')". */
const EXTRA_LINE_PATTERN = /^[ \t]*(?:[-•*][ \t]*)?\d*[ \t]*(?:pel[ií]culas?|ovas?|especial(?:es)?|pel[ií]s?)\b/i;

/**
 * Legacy Gemini layout that packed the count and episode length in one line:
 * "12 Episodios, 23-25 min por episodio".
 */
const COUNT_WITH_NOTE_PATTERN =
  /^([ \t]*)(\d+)([ \t]+(?:episodios?|caps?|capítulos?))([ \t]*[,;·•\-–—:]+[ \t]*)(.+?)[ \t]*$/i;

/** Same legacy line but with the note parenthesized: "12 Episodios (23-25 min por episodio)". */
const COUNT_WITH_PAREN_NOTE_PATTERN =
  /^([ \t]*)(\d+)([ \t]+(?:episodios?|caps?|capítulos?))([ \t]*\([ \t]*)(.+?)([ \t]*\))[ \t]*\.?[ \t]*$/i;

/** Episode length note: "23-25 min por episodio", "Duración 24 min por capítulo", "23 min c/u". */
const DURATION_NOTE_PATTERN =
  /^(?:duraci[oó]n[ \t]*[:·-]?[ \t]*)?\d+(?:[ \t]*(?:[-–—]|a)[ \t]*\d+)?[ \t]*(?:min(?:s|utos?)?|hs?|hrs?|horas?)\b(?:.*\b(?:episodio|cap[ií]tulo)s?\b.*|.*\b(?:c\/u|cada[ \t]+uno)\b.*|[ \t]*\.?[ \t]*)$/i;

const UNIT_WORD_PATTERN = /\b(episodios?|caps?|capítulos?)\b/i;

/** "Temporada 3 Anunciada:" block the app's template writes for future seasons. */
const ANNOUNCED_HEADER_PATTERN = /^\s*temporada\s+\d+\s+anunciada\s*:\s*$/i;
const PREMIERE_LINE_PATTERN = /^\s*-?\s*estreno\s*:.*$/i;

const seasonStatusSuffix = (status: AniListMediaStatus): string => {
  if (status === 'RELEASING') return ' (En emisión)';
  if (status === 'HIATUS') return ' (En pausa)';
  if (status === 'CANCELLED') return ' (Cancelada)';
  return '';
};

/** "- Temporada 2: 4/12 Caps (En emisión)" payload for one chain season. */
const formatChainSeasonCount = (season: AniListSeason, unit: string): string => {
  const total = season.episodes;
  const airing = season.status === 'RELEASING' || season.status === 'HIATUS';
  const aired = airing && season.nextEpisode !== undefined
    ? Math.max(0, season.nextEpisode - 1)
    : undefined;

  let count: string;
  if (aired !== undefined && total !== undefined) count = `${aired}/${total}`;
  else if (aired !== undefined) count = `${aired}/?`;
  else if (total !== undefined) count = `${total}`;
  else count = '?';
  return `${count} ${unit}${seasonStatusSuffix(season.status)}`;
};

/**
 * Builds the structure text for a franchise chain (season 1..N), mirroring the
 * layout the app already uses: released/airing seasons as rows, announced ones
 * as a separate block.
 */
const formatSeasonChain = (
  seasons: AniListSeason[],
  unit: string,
  extras: string[] = [],
  eol = '\n',
): string => {
  const released = seasons.filter(season => season.status !== 'NOT_YET_RELEASED');
  const announced = seasons.filter(season => season.status === 'NOT_YET_RELEASED');
  const lines: string[] = [
    released.length === 1 ? '1 Temporada' : `${released.length} Temporadas`,
  ];
  for (const season of released) {
    lines.push(`- Temporada ${season.number}: ${formatChainSeasonCount(season, unit)}`);
  }
  for (const season of announced) {
    lines.push(`Temporada ${season.number} Anunciada:`);
    if (season.startDate) lines.push(`- Estreno: ${season.startDate}`);
  }
  // Old app templates appended movies/OVAs after the rows; keep those notes
  // instead of dropping them when the season rows are regenerated.
  lines.push(...extras);
  return lines.join(eol);
};

const extractExtraLines = (value: string | undefined): string[] => {
  const extras: string[] = [];
  const push = (line: string): void => {
    const trimmed = line.trim();
    if (trimmed.length > 0 && !extras.includes(trimmed)) extras.push(trimmed);
  };

  for (const line of (value ?? '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    // The duration note may be embedded in the legacy one-line count or sit on
    // its own line after the season rows were generated once.
    const combined = trimmed.match(COUNT_WITH_NOTE_PATTERN);
    if (combined && DURATION_NOTE_PATTERN.test(combined[5])) {
      push(combined[5]);
      continue;
    }
    const parenCombined = trimmed.match(COUNT_WITH_PAREN_NOTE_PATTERN);
    if (parenCombined && DURATION_NOTE_PATTERN.test(parenCombined[5])) {
      push(parenCombined[5]);
      continue;
    }
    if (DURATION_NOTE_PATTERN.test(trimmed)) {
      push(trimmed);
      continue;
    }
    if (EXTRA_LINE_PATTERN.test(trimmed)) push(trimmed);
  }

  return extras;
};

/**
 * True when `totalContent` is empty, a one-line count, or the app's own
 * season layout. Only those are safe to regenerate from AniList: anything else
 * carries the user's own notes/structure.
 */
const isOwnedSeasonLayout = (value: string | undefined): boolean => {
  const text = (value ?? '').trim();
  // "?" is the placeholder older Gemini responses wrote when the field was
  // missing, so it means "nothing written by the user" just like empty.
  if (!text || text === '?') return true;
  if (SIMPLE_COUNT_PATTERN.test(text)) return true;
  if (SEASON_SUMMARY_PATTERN.test(text)) return true;
  if (SEASON_PAREN_PATTERN.test(text)) return true;
  const withNote = text.match(COUNT_WITH_NOTE_PATTERN);
  if (withNote && DURATION_NOTE_PATTERN.test(withNote[5])) return true;
  const withParenNote = text.match(COUNT_WITH_PAREN_NOTE_PATTERN);
  if (withParenNote && DURATION_NOTE_PATTERN.test(withParenNote[5])) return true;

  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines.length === 0) return true;

  if (!SEASON_HEADER_PATTERN.test(lines[0])) {
    // A lone headerless season-1 row that only holds a count is app-shaped
    // too; several headerless rows are the user's own numbering and stay.
    if (lines.length !== 1) return false;
    const row = lines[0].match(SEASON_ROW_PATTERN);
    if (!row || Number(row[2]) !== 1) return false;
    return COUNT_BODY_PATTERN.test(row[4]);
  }

  for (let index = 1; index < lines.length; index += 1) {
    const row = lines[index].match(SEASON_ROW_PATTERN);
    if (row) {
      // A row with free-form notes after the colon is the user's structure,
      // not the app's count template.
      if (!COUNT_BODY_PATTERN.test(row[4])) return false;
      continue;
    }
    if (ANNOUNCED_HEADER_PATTERN.test(lines[index])) {
      if (index + 1 < lines.length && PREMIERE_LINE_PATTERN.test(lines[index + 1])) index += 1;
      continue;
    }
    if (EXTRA_LINE_PATTERN.test(lines[index])) continue;
    if (DURATION_NOTE_PATTERN.test(lines[index])) continue;
    return false;
  }
  // Header-only ("1 Temporada") is a season count without notes: safe to
  // regenerate as the full layout when AniList knows several seasons.
  return true;
};

const structureUnit = (value: string | undefined, mediaType: AIWorkData['mediaType']): string => {
  const trimmed = (value ?? '').trim();
  const withNote = trimmed.match(COUNT_WITH_NOTE_PATTERN);
  if (withNote && DURATION_NOTE_PATTERN.test(withNote[5])) return withNote[3].trim();
  const withParenNote = trimmed.match(COUNT_WITH_PAREN_NOTE_PATTERN);
  if (withParenNote && DURATION_NOTE_PATTERN.test(withParenNote[5])) return withParenNote[3].trim();

  // One-line counts and season summaries already carry the user's unit; keep
  // it when the text is expanded into the vertical layout.
  if (
    SIMPLE_COUNT_PATTERN.test(trimmed) ||
    SEASON_SUMMARY_PATTERN.test(trimmed) ||
    SEASON_PAREN_PATTERN.test(trimmed)
  ) {
    const unit = trimmed.match(UNIT_WORD_PATTERN)?.[1];
    if (unit) return unit;
  }

  const lines = (value ?? '').split(/\r?\n/);
  for (const line of lines) {
    const row = line.match(SEASON_ROW_PATTERN);
    if (!row) continue;
    const unit = row[4].match(UNIT_WORD_PATTERN)?.[1];
    if (unit) return unit;
  }
  return mediaType === 'Anime' ? 'Caps' : 'Capítulos';
};

/** The count facts AniList reports for one entry. */
interface EntryCount {
  /** Total the entry declares, when known. */
  total?: number;
  /** Episodes already aired (next episode - 1), when airing and known. */
  aired?: number;
  airing: boolean;
}

const positive = (value: number | null | undefined): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;

/**
 * The number AniList owns for this entry: episodes for an anime, chapters for
 * manga/manhwa/comic. Undefined when the entry does not report it (ongoing
 * works often leave it null), in which case no count is invented.
 */
const countForEntry = (
  details: AiringDetails,
  mediaType: AIWorkData['mediaType'],
): EntryCount => {
  if (mediaType === 'Anime') {
    const airing = details.snapshot.isAiring;
    const next = airing ? positive(details.snapshot.nextEpisode) : undefined;
    return {
      total: positive(details.snapshot.totalEpisodes),
      aired: next !== undefined ? Math.max(0, next - 1) : undefined,
      airing,
    };
  }
  if (mediaType === 'Manga' || mediaType === 'Manhwa' || mediaType === 'Comic') {
    return { total: positive(details.meta?.chapters), airing: false };
  }
  return { airing: false };
};

/**
 * One AniList entry is one cour/season. The progress denominator and the
 * structure text are refreshed only while the item still represents that
 * single entry; a multi-season item is left untouched.
 */
const isSingleEntry = (tracking: UserTrackingData): boolean =>
  tracking.totalSeasons <= 1 &&
  tracking.currentSeason <= 1 &&
  !tracking.accumulated_consumption;

/**
 * The count text for one season row/simple value. Airing entries show how many
 * episodes are out against the declared total, the same shape the app's own
 * templates use ("3/12 Caps (En emisión)"). Never returns a number below what
 * the user already logged, so a stale answer cannot make progress disappear.
 */
const formatCountCore = (count: EntryCount, watchedEpisodes: number): string | undefined => {
  const hasTotal = count.total !== undefined && count.total >= watchedEpisodes;
  const hasAired =
    count.airing && count.aired !== undefined && count.aired >= watchedEpisodes;

  if (hasTotal && hasAired) return `${count.aired}/${count.total}`;
  if (hasTotal) return `${count.total}`;
  if (count.total === undefined && hasAired) return `${count.aired}/?`;
  return undefined;
};

const formatCountValue = (count: EntryCount, unit: string, watchedEpisodes: number): string | undefined => {
  const core = formatCountCore(count, watchedEpisodes);
  if (core === undefined) return undefined;
  return `${core} ${unit}${count.airing ? ' (En emisión)' : ''}`;
};

/**
 * Rewrites only the number(s) in the order the user already has:
 *
 *   - empty -> the plain count an AniList item gets ("12 episodios");
 *   - one-line count -> same unit, new number ("12 episodios" -> "24 episodios");
 *   - single-season template -> the season row is updated in place
 *     ("1 Temporadas\n- Temporada 1: 12 Caps" -> "... Temporada 1: 24 Caps"),
 *     keeping announced-season lines and the original line endings.
 *
 * A layout that describes several seasons, or anything else the user wrote by
 * hand (notes, custom text), is left untouched: one AniList entry cannot
 * describe a whole multi-season show. Returns undefined when the structure must
 * stay as it is.
 */
const structureForEntry = (
  current: string | undefined,
  count: EntryCount,
  mediaType: AIWorkData['mediaType'],
  watchedEpisodes: number,
): string | undefined => {
  const text = current ?? '';
  const trimmed = text.trim();
  const chapters = mediaType !== 'Anime';
  const plainUnit = chapters ? 'Capítulos' : 'episodios';
  const layoutUnit = chapters ? 'Capítulos' : 'Caps';

  // Empty (or the legacy "?" placeholder): write the same one-line count the
  // app gives a fresh AniList item ("12 episodios"); an airing entry without a
  // declared total only claims what has aired so far.
  if (!trimmed || trimmed === '?') {
    if (count.total !== undefined && count.total >= watchedEpisodes) {
      return `${count.total} ${plainUnit}`;
    }
    if (count.airing && count.aired !== undefined && count.aired >= watchedEpisodes) {
      return `${count.aired}/? ${plainUnit} (En emisión)`;
    }
    return undefined;
  }

  // Legacy one-line count plus episode length: rewrite only the number so the
  // user's wording and the duration note stay ("12 Episodios, 23-25 min...").
  const withNote = trimmed.match(COUNT_WITH_NOTE_PATTERN);
  if (withNote && DURATION_NOTE_PATTERN.test(withNote[5])) {
    if (count.total === undefined || count.total < watchedEpisodes) return undefined;
    return `${withNote[1]}${count.total}${withNote[3]}${withNote[4]}${withNote[5].trim()}`;
  }
  const withParenNote = trimmed.match(COUNT_WITH_PAREN_NOTE_PATTERN);
  if (withParenNote && DURATION_NOTE_PATTERN.test(withParenNote[5])) {
    if (count.total === undefined || count.total < watchedEpisodes) return undefined;
    return `${withParenNote[1]}${count.total}${withParenNote[3]}${withParenNote[4]}${withParenNote[5].trim()}${withParenNote[6]}`;
  }

  // One-line count: keep the user's unit ("Caps" vs "episodios"). When the
  // line already carries an aired/total fraction or a status suffix, rewrite it
  // with the same airing rules as a season row.
  const simple = trimmed.match(SIMPLE_COUNT_PATTERN);
  if (simple) {
    const unit = simple[3];
    if (simple[2] !== undefined || simple[4] !== undefined) {
      const value = formatCountValue(count, unit, watchedEpisodes);
      if (value === undefined) return undefined;
      return value;
    }
    if (count.total === undefined || count.total < watchedEpisodes) return undefined;
    return `${count.total} ${unit}`;
  }

  // Old one-line season summary ("1 Temporada, 26 Caps"): rewrite the count in
  // place, keeping the wording and unit. A summary for several seasons cannot
  // come from a single AniList entry, so it is preserved.
  const summary = trimmed.match(SEASON_SUMMARY_PATTERN);
  if (summary) {
    if (Number(summary[1]) !== 1) return undefined;
    const unit = trimmed.match(UNIT_WORD_PATTERN)?.[1] ?? layoutUnit;
    const prefix = trimmed.match(SEASON_SUMMARY_PREFIX_PATTERN)?.[1];
    const value = formatCountValue(count, unit, watchedEpisodes);
    if (!prefix || value === undefined) return undefined;
    return `${prefix}${value}`;
  }

  // Parenthesized one-season summary ("1 Temporada (12 episodios)"): fill the
  // inner count in place and keep any airing suffix after the parenthesis.
  const parenSummary = trimmed.match(SEASON_PAREN_PATTERN);
  if (parenSummary) {
    if (Number(parenSummary[2]) !== 1) return undefined;
    const unit = parenSummary[4].match(UNIT_WORD_PATTERN)?.[1] ?? layoutUnit;
    const core = formatCountCore(count, watchedEpisodes);
    if (core === undefined) return undefined;
    const close = parenSummary[5].trimEnd();
    const status = count.airing ? ' (En emisión)' : '';
    return `${parenSummary[1]}${parenSummary[2]}${parenSummary[3]}${core} ${unit}${close}${status}`;
  }

  // Header-only ("1 Temporada"): fill in the row with the count AniList knows.
  const headerOnly = trimmed.match(SEASON_HEADER_PATTERN);
  if (headerOnly) {
    if (Number(headerOnly[1]) !== 1) return undefined;
    const value = formatCountValue(count, layoutUnit, watchedEpisodes);
    if (value === undefined) return undefined;
    return `1 Temporadas\n- Temporada 1: ${value}`;
  }

  const lines = text.split(/\r?\n/);
  const rows: Array<{ index: number; prefix: string; season: number; separator: string; body: string }> = [];
  let headerClaimsMoreSeasons = false;

  lines.forEach((line, index) => {
    const header = line.match(SEASON_HEADER_PATTERN);
    if (header && Number(header[1]) > 1) headerClaimsMoreSeasons = true;

    const row = line.match(SEASON_ROW_PATTERN);
    if (row) {
      rows.push({
        index,
        prefix: row[1],
        season: Number(row[2]),
        separator: row[3],
        body: row[4],
      });
    }
  });

  // Only the season-1 row of a layout that describes exactly one season is
  // owned by the entry. Several rows (or a header for more seasons) are the
  // user's multi-season structure: preserved.
  if (headerClaimsMoreSeasons || rows.length !== 1) return undefined;
  const row = rows[0];
  if (row.season !== 1) return undefined;
  if (!COUNT_BODY_PATTERN.test(row.body)) return undefined;

  const unit = row.body.match(UNIT_WORD_PATTERN)?.[1] ?? layoutUnit;
  const value = formatCountValue(count, unit, watchedEpisodes);
  if (value === undefined) return undefined;

  const nextLines = [...lines];
  nextLines[row.index] = `${row.prefix}${row.season}${row.separator}${value}`;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  return nextLines.join(eol);
};

/**
 * The season chain is factual, so the item's season total must reflect it.
 * Unlike `resolveSeasonCountSync` (TVmaze), which stops syncing once the user
 * logs any progress, this also raises the count for an in-progress work:
 * otherwise a show whose second season just finished keeps the stepper stuck
 * at "1/1" and the new season can never be reached. It only ever raises a
 * smaller count and never lowers a user-set larger count; a completed work
 * advances to the new season the same way a manual season-count edit does.
 */
const resolveChainSeasonCountSync = (
  tracking: UserTrackingData,
  releasedSeasons: number,
): Partial<UserTrackingData> | null => {
  if (!Number.isFinite(releasedSeasons) || releasedSeasons <= 0) return null;
  if (releasedSeasons <= tracking.totalSeasons) return null;

  // A completed work that gains a finished season follows the same rule as the
  // manual season edit: commit the season just finished to history and move to
  // the new one. Only raising the counter would leave a "Completado 1/2" card
  // with no way to reach the new season.
  if (tracking.status === 'Completado') {
    const advanced = applySeasonCountChange(tracking, releasedSeasons);
    const patch: Partial<UserTrackingData> = {};
    if (advanced.totalSeasons !== tracking.totalSeasons) patch.totalSeasons = advanced.totalSeasons;
    if (advanced.currentSeason !== tracking.currentSeason) patch.currentSeason = advanced.currentSeason;
    if (advanced.watchedEpisodes !== tracking.watchedEpisodes) patch.watchedEpisodes = advanced.watchedEpisodes;
    if (advanced.accumulated_consumption !== tracking.accumulated_consumption) {
      patch.accumulated_consumption = advanced.accumulated_consumption;
    }
    if (advanced.status !== tracking.status) patch.status = advanced.status;
    return Object.keys(patch).length > 0 ? patch : null;
  }

  return { totalSeasons: releasedSeasons };
};

/**
 * The explicit "ACTUALIZAR" pass for an AniList-covered work (Anime, Manga,
 * Manhwa). Replaces the old Gemini path, which on the free tier has no Google
 * Search grounding and therefore cannot report a fresh airing status.
 *
 * It refreshes the facts AniList owns:
 *   - status, genres, cover (fill-only) and the airing/tags/sequel cache;
 *   - the episode/chapter count in the structure field (`totalContent`),
 *     regenerating the app's season layout from the franchise's season chain
 *     when AniList links several seasons (including finished ones), and
 *     updating one row/simple value for a lone entry;
 *   - the progress denominator (`totalEpisodesInSeason`) for the current
 *     season.
 *
 * A custom structure (text written by the user) is never overwritten, and a
 * count below the episodes the user already logged never shrinks progress.
 *
 * An unlinked item is matched once (same resolver as the airing hook). A miss is
 * not an error: it returns no changes and the card reports it is up to date.
 */
export async function refreshAniListMedia(item: MediaItem): Promise<AniListRefresh> {
  if (resolveAniListScope(item) === null) return { updatedData: {}, hasChanges: false };

  let working = item;
  if (!working.aiData.anilist) {
    const result = await resolveAniListMatch(working);
    if (result.status !== 'matched' || !result.match) return { updatedData: {}, hasChanges: false };
    working = applyMatchResult(working, result);
  }

  const anilist = working.aiData.anilist;
  if (!anilist) return { updatedData: {}, hasChanges: false };

  const includeSeasons = item.aiData.mediaType === 'Anime';
  const snapshots = includeSeasons
    ? await fetchAiringSnapshots([anilist.id], { includeSeasons: true })
    : await fetchAiringSnapshots([anilist.id]);
  const details = snapshots.get(anilist.id);
  if (!details) return { updatedData: {}, hasChanges: false };

  const withSnapshot = applyAiringSnapshots(working, snapshots);
  const updatedData: Partial<AIWorkData> = {};
  const updatedTracking: Partial<UserTrackingData> = {};

  const status = ANILIST_STATUS_LABEL[details.snapshot.status];
  if (status && !sameText(status, item.aiData.status)) {
    updatedData.status = status;
  }

  const genres = details.meta?.genres;
  if (Array.isArray(genres) && genres.length > 0 && !sameList(genres, item.aiData.genres)) {
    updatedData.genres = [...genres];
  }

  // The cover may only fill a hole: an existing URL or a user upload is theirs.
  const cover = item.aiData.coverImage ? undefined : details.meta?.coverImage;
  if (cover && !sameText(cover, item.aiData.coverImage)) {
    updatedData.coverImage = cover;
  }

  const mediaType = item.aiData.mediaType;
  const tracking = item.trackingData;
  // AniList models each TV season as its own entry linked by relations: two or
  // more entries make a season chain. A lone entry is the single-entry path.
  const seasons =
    Array.isArray(details.seasons) && details.seasons.length > 1 ? details.seasons : null;

  if (seasons) {
    // Only the app's own layout is regenerated; the user's custom text stays.
    if (isOwnedSeasonLayout(item.aiData.totalContent)) {
      const current = item.aiData.totalContent ?? '';
      const structure = formatSeasonChain(
        seasons,
        structureUnit(current, mediaType),
        extractExtraLines(current),
        current.includes('\r\n') ? '\r\n' : '\n',
      );
      if (!sameText(structure, item.aiData.totalContent)) {
        updatedData.totalContent = structure;
      }
    }

    const releasedSeasons = seasons.filter(season => season.status !== 'NOT_YET_RELEASED').length;
    const seasonSync = resolveChainSeasonCountSync(tracking, releasedSeasons);
    if (seasonSync) Object.assign(updatedTracking, seasonSync);
  } else if (isSingleEntry(tracking)) {
    const count = countForEntry(details, mediaType);
    const structure = structureForEntry(
      item.aiData.totalContent,
      count,
      mediaType,
      tracking.watchedEpisodes,
    );
    if (structure !== undefined && !sameText(structure, item.aiData.totalContent)) {
      updatedData.totalContent = structure;
    }
  }

  // Progress denominator: the episodes the current season really has.
  let seasonEpisodes: number | undefined;
  if (seasons) {
    const index = tracking.currentSeason - 1;
    const current = index >= 0 && index < seasons.length ? seasons[index] : undefined;
    if (current && current.status !== 'NOT_YET_RELEASED') seasonEpisodes = current.episodes;
  } else if (isSingleEntry(tracking)) {
    seasonEpisodes = countForEntry(details, mediaType).total;
  }
  if (
    seasonEpisodes !== undefined &&
    seasonEpisodes >= tracking.watchedEpisodes &&
    seasonEpisodes !== tracking.totalEpisodesInSeason
  ) {
    updatedTracking.totalEpisodesInSeason = seasonEpisodes;
  }

  // The snapshot carries a fresh `fetchedAt`, so it always represents a refresh
  // even when no visible field changed.
  if (withSnapshot.aiData.anilist) {
    updatedData.anilist = withSnapshot.aiData.anilist;
  }

  const hasTrackingChanges = Object.keys(updatedTracking).length > 0;
  return {
    updatedData,
    ...(hasTrackingChanges ? { updatedTracking } : {}),
    hasChanges: Object.keys(updatedData).length > 0 || hasTrackingChanges,
  };
}
