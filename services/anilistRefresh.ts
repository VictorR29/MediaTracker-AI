/*
 * Project: MediaTracker AI
 * Copyright (C) 2026 Victor Ramones
 * Licensed under the GNU General Public License v3.0
 */
import type { AIWorkData, AniListMediaStatus, MediaItem } from '../types';
import {
  applyAiringSnapshots,
  applyMatchResult,
  fetchAiringSnapshots,
  resolveAniListMatch,
  resolveAniListScope,
} from './anilistService';

export interface AniListRefresh {
  /** Only the fields the AniList snapshot owns, compared against current values. */
  updatedData: Partial<AIWorkData>;
  hasChanges: boolean;
}

/**
 * Spanish badge labels. The deck already translates FINISHED/RELEASING the
 * same way, and AiringBlock uses the remaining three, so the card's status
 * badge stays consistent with the rest of the UI.
 */
const STATUS_LABEL: Record<AniListMediaStatus, string> = {
  FINISHED: 'Finalizado',
  RELEASING: 'En emisión',
  NOT_YET_RELEASED: 'Próximamente',
  HIATUS: 'En pausa',
  CANCELLED: 'Cancelada',
};

const sameText = (a: string | undefined, b: string | undefined): boolean =>
  (a ?? '').trim() === (b ?? '').trim();

const sameList = (a: string[] | undefined, b: string[] | undefined): boolean => {
  const left = Array.isArray(a) ? a : [];
  const right = Array.isArray(b) ? b : [];
  return left.length === right.length && left.every((value, index) => sameText(value, right[index]));
};

/**
 * The explicit "ACTUALIZAR" pass for an AniList-covered work (Anime, Manga,
 * Manhwa). Replaces the old Gemini path, which on the free tier has no Google
 * Search grounding and therefore cannot report a fresh airing status.
 *
 * Scope is deliberately narrower than the previous Gemini update:
 *   - status comes from the airing snapshot (the fresh fact AniList owns);
 *   - genres, cover (fill-only) and the airing/tags/sequel cache ride along;
 *   - `totalContent` is left alone: one AniList entry is a single cour/season,
 *     so writing its episode count would clobber a multi-season structure the
 *     user already has. The AiringBlock shows the per-entry count live.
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

  const status = STATUS_LABEL[details.snapshot.status];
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

  // The snapshot carries a fresh `fetchedAt`, so it always represents a refresh
  // even when no visible field changed.
  if (withSnapshot.aiData.anilist) {
    updatedData.anilist = withSnapshot.aiData.anilist;
  }

  return { updatedData, hasChanges: Object.keys(updatedData).length > 0 };
}
