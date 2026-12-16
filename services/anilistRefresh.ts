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

/** "12 episodios", "179 Capítulos", "13 Caps": one number, one unit. */
const SIMPLE_COUNT_PATTERN = /^\s*\d+\s+(episodios?|caps?|capítulos?)\s*$/i;

/**
 * True only for an empty structure or a one-line count. A multi-season layout
 * (anything with a season word or several lines) belongs to the user: replacing
 * it with one AniList entry's episode count would destroy their structure.
 */
const isSimpleStructure = (value: string | undefined): boolean => {
  const text = (value ?? '').trim();
  if (!text) return true;
  if (text.includes('\n')) return false;
  if (/temporadas?/i.test(text)) return false;
  return SIMPLE_COUNT_PATTERN.test(text);
};

const countUnit = (current: string | undefined, mediaType: AIWorkData['mediaType']): string => {
  const match = (current ?? '').trim().match(SIMPLE_COUNT_PATTERN);
  if (match) return match[1];
  return mediaType === 'Anime' ? 'episodios' : 'Capítulos';
};

/**
 * The number AniList owns for this entry: episodes for an anime, chapters for
 * manga/manhwa/comic. Undefined when the entry does not report it (ongoing
 * works often leave it null), in which case no count is invented.
 */
const countForEntry = (
  details: AiringDetails,
  mediaType: AIWorkData['mediaType'],
): number | undefined => {
  if (mediaType === 'Anime') {
    const episodes = details.snapshot.totalEpisodes;
    return typeof episodes === 'number' && episodes > 0 ? episodes : undefined;
  }
  if (mediaType === 'Manga' || mediaType === 'Manhwa' || mediaType === 'Comic') {
    const chapters = details.meta?.chapters;
    return typeof chapters === 'number' && chapters > 0 ? chapters : undefined;
  }
  return undefined;
};

/**
 * One AniList entry is one cour/season. The progress denominator and the
 * single-line structure can be refreshed only while the item still represents
 * that single entry; a multi-season item is left untouched.
 */
const isSingleEntry = (tracking: UserTrackingData): boolean =>
  tracking.totalSeasons <= 1 &&
  tracking.currentSeason <= 1 &&
  !tracking.accumulated_consumption;

/**
 * The explicit "ACTUALIZAR" pass for an AniList-covered work (Anime, Manga,
 * Manhwa). Replaces the old Gemini path, which on the free tier has no Google
 * Search grounding and therefore cannot report a fresh airing status.
 *
 * It refreshes the facts AniList owns:
 *   - status, genres, cover (fill-only) and the airing/tags/sequel cache;
 *   - the episode/chapter count for a single-entry item, in both places the
 *     card shows it: `totalContent` ("12 episodios") and the progress
 *     denominator (`totalEpisodesInSeason`).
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
  if (count !== undefined && isSingleEntry(item.trackingData) && count >= item.trackingData.watchedEpisodes) {
    if (isSimpleStructure(item.aiData.totalContent)) {
      const content = `${count} ${countUnit(item.aiData.totalContent, item.aiData.mediaType)}`;
      if (!sameText(content, item.aiData.totalContent)) {
        updatedData.totalContent = content;
      }
    }
    if (count !== item.trackingData.totalEpisodesInSeason) {
      updatedTracking.totalEpisodesInSeason = count;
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
