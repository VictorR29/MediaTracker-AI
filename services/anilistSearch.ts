/*
 * Project: MediaTracker AI
 * Copyright (C) 2026 Victor Ramones
 * Licensed under the GNU General Public License v3.0
 */
import type { AIWorkData, AniListMediaStatus, AniListTag, MediaItem } from '../types';
import { ANILIST_STATUS_LABEL } from './anilistLabels';
import {
  normalizeAniListText,
  postGraphQL,
  scoreAniListTitle,
} from './anilistService';
import { toSynopsis } from './anilistDiscovery';
import { translateSynopsis } from './synopsisTranslation';

/**
 * Add-work search backed by AniList.
 *
 * The Gemini free tier has no Google Search grounding on the 3.x family, so an
 * AI search can only fill fresh data from the model's training knowledge.
 * AniList is free, needs no key and is authoritative for anime/manga/manhwa,
 * so it answers first; SearchView falls back to Gemini when no confident
 * AniList match exists (movies, books, shows, comics).
 */

const ADD_SEARCH_PAGE_SIZE = 12;

/**
 * Minimum title similarity (same scale as `resolveAniListMatch`): 100 exact,
 * 90 all query words present, 80 substring on 3+ tokens, 70 strong overlap.
 * A lower score lets a sequel or a loosely related entry win a lookup for its
 * parent title.
 */
const MIN_MATCH_SCORE = 70;

/**
 * Rejects obscure namesakes. Searches for films/shows like "Fight Club",
 * "Avatar" or "Dark" can match an exact-title manga/OVA with tiny popularity;
 * a floor keeps those on the Gemini path while every recognizable anime/manga
 * is well above it (tens of thousands of users).
 */
const MIN_POPULARITY = 2_000;

/** AniList's `MUSIC` entries are videos for songs, not a library work. */
const EXCLUDED_FORMATS = new Set(['MUSIC']);

const QUERY_HINT_PATTERN = /\s+(manhwa|webtoon|manga|anime)\s*$/i;

export interface AniListAddSearchOptions {
  apiKey?: string;
  /**
   * Medium Gemini already classified. Restricts the AniList lookup to the same
   * side (ANIME vs MANGA) when the raw query was only an alias or partial title.
   */
  typeHint?: 'Anime' | 'Manga' | 'Manhwa';
  /**
   * The user asked for a movie. Only theatrical entries qualify, which is how
   * an anime film is found without returning its parent TV series.
   */
  onlyMovies?: boolean;
  /** Translate the synopsis with the API key. Defaults to true when a key exists. */
  translate?: boolean;
}

interface AddSearchTitle {
  romaji?: string | null;
  english?: string | null;
  native?: string | null;
}

interface PartialDate {
  year?: number | null;
  month?: number | null;
  day?: number | null;
}

interface RawAddMedia {
  id?: number | null;
  title?: AddSearchTitle | null;
  synonyms?: string[] | null;
  format?: string | null;
  type?: string | null;
  seasonYear?: number | null;
  startDate?: PartialDate | null;
  endDate?: PartialDate | null;
  episodes?: number | null;
  chapters?: number | null;
  duration?: number | null;
  countryOfOrigin?: string | null;
  status?: AniListMediaStatus | null;
  isAdult?: boolean | null;
  genres?: string[] | null;
  tags?: { name?: string | null; rank?: number | null }[] | null;
  coverImage?: { large?: string | null; color?: string | null } | null;
  description?: string | null;
  popularity?: number | null;
}

interface AddSearchPageResponse {
  Page?: { media?: (RawAddMedia | null)[] | null } | null;
}

/**
 * Same query shape as the candidate search, but without a required `type` so
 * one request covers both ANIME and MANGA. `type` is only added when the query
 * carries an explicit medium suffix or the caller supplies a type hint.
 */
const buildAddSearchQuery = (withType: boolean): string => `
query (${withType ? '$type: MediaType, ' : ''}$search: String, $perPage: Int) {
  Page(perPage: $perPage) {
    media(search: $search, ${withType ? 'type: $type, ' : ''}sort: SEARCH_MATCH) {
      id
      title { romaji english native }
      synonyms
      format
      type
      seasonYear
      startDate { year month day }
      endDate { year month day }
      episodes
      chapters
      duration
      countryOfOrigin
      status
      isAdult
      genres
      tags { name rank }
      coverImage { large color }
      description
      popularity
    }
  }
}`;

interface ParsedQueryHint {
  search: string;
  type?: 'ANIME' | 'MANGA';
  preferKorean?: boolean;
}

const parseQueryHint = (raw: string): ParsedQueryHint => {
  const trimmed = raw.trim();
  const match = trimmed.match(QUERY_HINT_PATTERN);
  if (!match) return { search: trimmed };

  const search = trimmed.slice(0, match.index).trim();
  if (!search) return { search: trimmed };

  const hint = match[1].toLowerCase();
  return {
    search,
    type: hint === 'anime' ? 'ANIME' : 'MANGA',
    preferKorean: hint === 'manhwa' || hint === 'webtoon',
  };
};

const resolveScope = (
  parsed: ParsedQueryHint,
  typeHint?: AniListAddSearchOptions['typeHint'],
): { type?: 'ANIME' | 'MANGA'; preferKorean: boolean } => {
  // A suffix the user actually typed is explicit intent and beats a hint.
  if (parsed.type) {
    return { type: parsed.type, preferKorean: parsed.preferKorean === true };
  }
  if (typeHint === 'Anime') return { type: 'ANIME', preferKorean: false };
  if (typeHint === 'Manga') return { type: 'MANGA', preferKorean: false };
  if (typeHint === 'Manhwa') return { type: 'MANGA', preferKorean: true };
  return { preferKorean: false };
};

const formatPartialDate = (date?: PartialDate | null): string | undefined => {
  const year = date?.year;
  if (typeof year !== 'number' || !Number.isFinite(year) || year <= 0) return undefined;

  const month =
    typeof date?.month === 'number' && date.month >= 1 && date.month <= 12
      ? date.month
      : undefined;
  const day =
    typeof date?.day === 'number' && date.day >= 1 && date.day <= 31 ? date.day : undefined;

  if (month === undefined) return String(year);
  const paddedMonth = String(month).padStart(2, '0');
  if (day === undefined) return `${year}-${paddedMonth}`;
  return `${year}-${paddedMonth}-${String(day).padStart(2, '0')}`;
};

const pickTitle = (raw: RawAddMedia): { title: string; originalTitle?: string } => {
  const english = raw.title?.english?.trim() ?? '';
  const romaji = raw.title?.romaji?.trim() ?? '';
  const native = raw.title?.native?.trim() ?? '';

  const title = english || romaji || native;
  if (!title) return { title: '' };

  if (title === english && romaji && romaji !== title) return { title, originalTitle: romaji };
  if (title === romaji && native && native !== title) return { title, originalTitle: native };
  return { title };
};

const resolveMediaType = (raw: RawAddMedia): AIWorkData['mediaType'] => {
  if (raw.type === 'ANIME') {
    // The app classifies anime films as movies, not as a series.
    return raw.format === 'MOVIE' ? 'Pelicula' : 'Anime';
  }
  if (raw.format === 'NOVEL') return 'Libro';
  return raw.countryOfOrigin === 'KR' ? 'Manhwa' : 'Manga';
};

const formatDuration = (rawMinutes?: number | null): string => {
  if (typeof rawMinutes !== 'number' || !Number.isFinite(rawMinutes) || rawMinutes <= 0) return '';
  const hours = Math.floor(rawMinutes / 60);
  const minutes = rawMinutes % 60;
  if (hours > 0 && minutes > 0) return `${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h`;
  return `${minutes}m`;
};

const formatTotalContent = (raw: RawAddMedia, mediaType: AIWorkData['mediaType']): string => {
  if (mediaType === 'Pelicula') {
    const duration = formatDuration(raw.duration);
    return duration ? `Duración ${duration}` : '';
  }

  if (mediaType === 'Anime') {
    return typeof raw.episodes === 'number' && raw.episodes > 0
      ? `${raw.episodes} episodios`
      : '';
  }

  return typeof raw.chapters === 'number' && raw.chapters > 0
    ? `${raw.chapters} Capítulos`
    : '';
};

const mapTags = (raw: RawAddMedia['tags']): AniListTag[] => {
  if (!Array.isArray(raw)) return [];
  const tags: AniListTag[] = [];
  for (const tag of raw) {
    const name = typeof tag?.name === 'string' ? tag.name.trim() : '';
    if (!name) continue;
    const rank = tag?.rank;
    tags.push(
      typeof rank === 'number' && Number.isFinite(rank)
        ? { name, rank: Math.min(100, Math.max(0, rank)) }
        : { name },
    );
  }
  return tags;
};

const isUsable = (raw: RawAddMedia | null | undefined): raw is RawAddMedia & { id: number } => {
  if (!raw) return false;
  if (typeof raw.id !== 'number' || !Number.isFinite(raw.id) || raw.id <= 0) return false;
  if (raw.isAdult === true) return false;
  if (typeof raw.format === 'string' && EXCLUDED_FORMATS.has(raw.format)) return false;
  return true;
};

const popularityOf = (raw: RawAddMedia): number =>
  typeof raw.popularity === 'number' && Number.isFinite(raw.popularity) ? raw.popularity : 0;

const titleFields = (raw: RawAddMedia): (string | null | undefined)[] => [
  raw.title?.romaji,
  raw.title?.english,
  raw.title?.native,
  ...(Array.isArray(raw.synonyms) ? raw.synonyms : []),
];

/**
 * Library matching uses exact-ish Jaccard scores, which is right for a stored
 * title but misses long spoken queries like "Demon Slayer Mugen Train" when the
 * canonical title inserts words in between. For multi-word searches, every
 * query token appearing in a title scores 90 (below a true exact match).
 */
const scoreAddCandidate = (query: string, raw: RawAddMedia): number => {
  const fields = titleFields(raw);
  let best = scoreAniListTitle(query, fields);

  const queryTokens = normalizeAniListText(query).split(' ').filter(Boolean);
  if (queryTokens.length < 2) return best;

  for (const field of fields) {
    if (typeof field !== 'string' || field.length === 0) continue;
    const tokens = new Set(normalizeAniListText(field).split(' ').filter(Boolean));
    if (queryTokens.every(token => tokens.has(token))) {
      best = Math.max(best, 90);
      break;
    }
  }
  return best;
};

const buildItem = (
  raw: RawAddMedia & { id: number },
  synopsis: string,
  score: number,
  now: number,
): MediaItem | null => {
  const picked = pickTitle(raw);
  if (!picked.title) return null;

  const mediaType = resolveMediaType(raw);
  const genres = Array.isArray(raw.genres)
    ? raw.genres.filter((genre): genre is string => typeof genre === 'string' && genre.length > 0)
    : [];
  const cover = raw.coverImage?.large ?? undefined;
  const isMovie = mediaType === 'Pelicula';
  const countsChapters = mediaType === 'Manhwa' || mediaType === 'Manga' || mediaType === 'Libro';
  const totalEpisodesInSeason = isMovie
    ? 0
    : countsChapters
      ? (typeof raw.chapters === 'number' && raw.chapters > 0 ? raw.chapters : 0)
      : (typeof raw.episodes === 'number' && raw.episodes > 0 ? raw.episodes : 0);
  const status = raw.status ? ANILIST_STATUS_LABEL[raw.status] : '';
  const scopeCovered = mediaType === 'Anime' || mediaType === 'Manga' || mediaType === 'Manhwa';
  const endDate = formatPartialDate(raw.endDate);
  const releaseDate =
    formatPartialDate(raw.startDate) ??
    (typeof raw.seasonYear === 'number' && raw.seasonYear > 0 ? String(raw.seasonYear) : undefined);

  return {
    id: 'preview',
    aiData: {
      title: picked.title,
      ...(picked.originalTitle ? { originalTitle: picked.originalTitle } : {}),
      mediaType,
      synopsis: synopsis || 'Sinopsis no disponible.',
      genres: [...genres],
      status: status || 'Desconocido',
      totalContent: formatTotalContent(raw, mediaType),
      coverDescription: '',
      coverImage: cover,
      sourceUrls: [],
      primaryColor: raw.coverImage?.color ?? '#c084fc',
      ...(releaseDate ? { releaseDate } : {}),
      ...(endDate ? { endDate } : {}),
      ...(scopeCovered
        ? {
            anilist: {
              id: raw.id,
              matchedTitle: picked.title,
              matchedBy: 'title' as const,
              confidence: score === 100 ? ('exact' as const) : ('high' as const),
              resolvedAt: now,
              genres: [...genres],
              tags: mapTags(raw.tags),
            },
          }
        : {}),
    },
    trackingData: {
      status: 'Sin empezar',
      currentSeason: isMovie ? 0 : 1,
      totalSeasons: isMovie ? 0 : 1,
      watchedEpisodes: 0,
      totalEpisodesInSeason,
      emotionalTags: [],
      favoriteCharacters: [],
      rating: '',
      comment: '',
    },
    createdAt: now,
  };
};

/**
 * Searches AniList for an add-work preview. Returns null when no confident,
 * recognizable match exists (or on any network/GraphQL failure) so the caller
 * can fall through to the Gemini search path.
 *
 * When an API key is available and `translate` is not disabled, the English
 * synopsis is translated through the existing translation service; any failure
 * keeps the English text.
 */
export async function searchAniListMediaForAdd(
  rawQuery: string,
  options: AniListAddSearchOptions = {},
): Promise<MediaItem | null> {
  const parsed = parseQueryHint(rawQuery);
  if (!parsed.search) return null;

  const scope = resolveScope(parsed, options.typeHint);
  // MOVIE only exists under ANIME, so a movie search is always an anime lookup.
  if (options.onlyMovies) scope.type = 'ANIME';

  let data: AddSearchPageResponse;
  try {
    const variables: Record<string, unknown> = {
      search: parsed.search,
      perPage: ADD_SEARCH_PAGE_SIZE,
    };
    if (scope.type) variables.type = scope.type;
    data = await postGraphQL<AddSearchPageResponse>(
      buildAddSearchQuery(!!scope.type),
      variables,
    );
  } catch (error) {
    console.warn('AniList add search unavailable; falling back.', error);
    return null;
  }

  const media = data?.Page?.media ?? [];
  const ranked = media
    .filter(isUsable)
    .filter(candidate => !options.onlyMovies || candidate.format === 'MOVIE')
    .map(candidate => ({ candidate, score: scoreAddCandidate(parsed.search, candidate) }))
    .filter(entry => entry.score >= MIN_MATCH_SCORE && popularityOf(entry.candidate) >= MIN_POPULARITY)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (scope.preferKorean) {
        const korean =
          Number(b.candidate.countryOfOrigin === 'KR') - Number(a.candidate.countryOfOrigin === 'KR');
        if (korean !== 0) return korean;
      }
      const byPopularity = popularityOf(b.candidate) - popularityOf(a.candidate);
      if (byPopularity !== 0) return byPopularity;
      return (b.candidate.seasonYear ?? 0) - (a.candidate.seasonYear ?? 0);
    });

  const winner = ranked[0];
  if (!winner) return null;

  const synopsis = toSynopsis(winner.candidate.description);
  let item = buildItem(winner.candidate, synopsis, winner.score, Date.now());
  if (!item) return null;

  const key = typeof options.apiKey === 'string' ? options.apiKey.trim() : '';
  const shouldTranslate = options.translate !== false && key.length > 0;
  if (shouldTranslate && synopsis.length > 0) {
    const translated = await translateSynopsis(synopsis, key);
    if (translated) {
      item = { ...item, aiData: { ...item.aiData, synopsis: translated } };
    }
  }

  return item;
}
