/*
 * Project: MediaTracker AI
 * Copyright (C) 2026 Victor Ramones
 * Licensed under the GNU General Public License v3.0
 */
import type { AIWorkData, MediaItem, UserTrackingData } from '../types';
import { ANILIST_STATUS_LABEL } from './anilistLabels';
import {
  applyAiringSnapshots,
  applyMatchResult,
  fetchAiringSnapshots,
  resolveAniListMatch,
  resolveAniListScope,
} from './anilistService';
import type { AiringDetails } from './anilistService';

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

/** "12 episodios", "179 Capítulos", "13 Caps": one number, one unit, one line. */
const SIMPLE_COUNT_PATTERN = /^\s*\d+\s+(episodios?|caps?|capítulos?)\s*$/i;

/** "- Temporada 1: 12 Caps" or "- Temporada 2: 3/12 Caps (En emisión)". */
const SEASON_ROW_PATTERN = /^(\s*-?\s*temporada\s+)(\d+)(\s*:\s*)(.+?)\s*$/i;

/** "1 Temporadas", "2 Temporada": the header the app's own template writes. */
const SEASON_HEADER_PATTERN = /^\s*(\d+)\s+temporadas?\s*$/i;

const UNIT_WORD_PATTERN = /\b(episodios?|caps?|capítulos?)\b/i;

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
const formatCountValue = (count: EntryCount, unit: string, watchedEpisodes: number): string | undefined => {
  const hasTotal = count.total !== undefined && count.total >= watchedEpisodes;
  const hasAired =
    count.airing && count.aired !== undefined && count.aired >= watchedEpisodes;

  if (hasTotal && hasAired) return `${count.aired}/${count.total} ${unit} (En emisión)`;
  if (hasTotal) return count.airing ? `${count.total} ${unit} (En emisión)` : `${count.total} ${unit}`;
  if (count.total === undefined && hasAired) return `${count.aired}/? ${unit} (En emisión)`;
  return undefined;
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

  // Empty: write the same one-line count the app gives a fresh AniList item
  // ("12 episodios"); an airing entry without a declared total only claims what
  // has aired so far.
  if (!trimmed) {
    if (count.total !== undefined && count.total >= watchedEpisodes) {
      return `${count.total} ${plainUnit}`;
    }
    if (count.airing && count.aired !== undefined && count.aired >= watchedEpisodes) {
      return `${count.aired}/? ${plainUnit} (En emisión)`;
    }
    return undefined;
  }

  // One-line count: keep the user's unit ("Caps" vs "episodios").
  const simple = trimmed.match(SIMPLE_COUNT_PATTERN);
  if (simple) {
    if (count.total === undefined || count.total < watchedEpisodes) return undefined;
    return `${count.total} ${simple[1]}`;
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

  const unit = row.body.match(UNIT_WORD_PATTERN)?.[1] ?? layoutUnit;
  const value = formatCountValue(count, unit, watchedEpisodes);
  if (value === undefined) return undefined;

  const nextLines = [...lines];
  nextLines[row.index] = `${row.prefix}${row.season}${row.separator}${value}`;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  return nextLines.join(eol);
};

/**
 * The explicit "ACTUALIZAR" pass for an AniList-covered work (Anime, Manga,
 * Manhwa). Replaces the old Gemini path, which on the free tier has no Google
 * Search grounding and therefore cannot report a fresh airing status.
 *
 * It refreshes the facts AniList owns:
 *   - status, genres, cover (fill-only) and the airing/tags/sequel cache;
 *   - the episode/chapter count for a single-entry item, in the structure
 *     field (`totalContent`, in whatever layout the user already has) and the
 *     progress denominator (`totalEpisodesInSeason`).
 *
 * A multi-season structure is never overwritten: one AniList entry cannot
 * describe the whole show. The count also stays put when the new value is below
 * the episodes the user already logged, so a stale AniList answer cannot make a
 * watched episode disappear.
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

  const snapshots = await fetchAiringSnapshots([anilist.id]);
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

  const count = countForEntry(details, item.aiData.mediaType);
  if (isSingleEntry(item.trackingData)) {
    const structure = structureForEntry(
      item.aiData.totalContent,
      count,
      item.aiData.mediaType,
      item.trackingData.watchedEpisodes,
    );
    if (structure !== undefined && !sameText(structure, item.aiData.totalContent)) {
      updatedData.totalContent = structure;
    }

    if (
      count.total !== undefined &&
      count.total >= item.trackingData.watchedEpisodes &&
      count.total !== item.trackingData.totalEpisodesInSeason
    ) {
      updatedTracking.totalEpisodesInSeason = count.total;
    }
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
