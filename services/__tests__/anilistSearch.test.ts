import { describe, it, expect, vi, beforeEach } from 'vitest';

const postGraphQL = vi.fn();
const translateSynopsis = vi.fn();

vi.mock('../anilistService', async importOriginal => {
  const actual = await importOriginal<typeof import('../anilistService')>();
  return {
    ...actual,
    postGraphQL: (...args: unknown[]) => postGraphQL(...args),
  };
});

vi.mock('../synopsisTranslation', () => ({
  translateSynopsis: (...args: unknown[]) => translateSynopsis(...args),
}));

import { searchAniListMediaForAdd } from '../anilistSearch';

// --- Fixtures -----------------------------------------------------------------

interface NodeOverrides {
  id?: number;
  romaji?: string;
  english?: string | null;
  native?: string | null;
  synonyms?: string[];
  format?: string;
  type?: string;
  seasonYear?: number | null;
  startDate?: { year?: number | null; month?: number | null; day?: number | null } | null;
  endDate?: { year?: number | null; month?: number | null; day?: number | null } | null;
  episodes?: number | null;
  chapters?: number | null;
  duration?: number | null;
  countryOfOrigin?: string | null;
  status?: string;
  isAdult?: boolean;
  genres?: string[];
  tags?: { name: string; rank?: number }[];
  coverImage?: { large?: string | null; color?: string | null } | null;
  description?: string | null;
  popularity?: number | null;
}

const node = (overrides: NodeOverrides = {}) => ({
  id: overrides.id ?? 1,
  title: {
    romaji: overrides.romaji ?? 'Solo Leveling',
    english: overrides.english === undefined ? 'Solo Leveling' : overrides.english,
    native: overrides.native ?? null,
  },
  synonyms: overrides.synonyms ?? [],
  format: overrides.format ?? 'TV',
  type: overrides.type ?? 'ANIME',
  seasonYear: overrides.seasonYear === undefined ? 2024 : overrides.seasonYear,
  startDate: overrides.startDate === undefined ? { year: 2024, month: 1, day: 6 } : overrides.startDate,
  endDate: overrides.endDate ?? null,
  episodes: overrides.episodes === undefined ? 12 : overrides.episodes,
  chapters: overrides.chapters ?? null,
  duration: overrides.duration ?? null,
  countryOfOrigin: overrides.countryOfOrigin ?? 'JP',
  status: overrides.status ?? 'FINISHED',
  isAdult: overrides.isAdult ?? false,
  genres: overrides.genres ?? ['Action', 'Fantasy'],
  tags: overrides.tags ?? [],
  coverImage:
    overrides.coverImage === undefined
      ? { large: 'https://img.example/cover.jpg', color: '#123456' }
      : overrides.coverImage,
  description:
    overrides.description === undefined
      ? '<p>When a <b>weak</b> hunter awakens, everything changes.</p><br>(Source: Webtoon)'
      : overrides.description,
  popularity: overrides.popularity === undefined ? 471_063 : overrides.popularity,
});

const payload = (nodes: ReturnType<typeof node>[]) => ({ Page: { media: nodes } });

const lastRequest = () => {
  const [query, variables] = postGraphQL.mock.calls[postGraphQL.mock.calls.length - 1] as [
    string,
    Record<string, unknown>,
  ];
  return { query, variables };
};

describe('searchAniListMediaForAdd', () => {
  beforeEach(() => {
    postGraphQL.mockReset();
    translateSynopsis.mockReset();
  });

  it('maps an exact Anime match into a preview item with fresh AniList data', async () => {
    postGraphQL.mockResolvedValue(
      payload([
        node({
          id: 151807,
          romaji: 'Ore dake Level Up na Ken',
          english: 'Solo Leveling',
          native: '나 혼자만 레벨업',
          status: 'RELEASING',
          tags: [{ name: 'Isekai', rank: 82 }],
        }),
      ]),
    );

    const item = await searchAniListMediaForAdd('Solo Leveling');

    expect(item).not.toBeNull();
    expect(item!.id).toBe('preview');
    expect(item!.aiData).toMatchObject({
      title: 'Solo Leveling',
      originalTitle: 'Ore dake Level Up na Ken',
      mediaType: 'Anime',
      synopsis: 'When a weak hunter awakens, everything changes.',
      genres: ['Action', 'Fantasy'],
      status: 'En emisión',
      totalContent: '12 episodios',
      coverImage: 'https://img.example/cover.jpg',
      primaryColor: '#123456',
      releaseDate: '2024-01-06',
      anilist: {
        id: 151807,
        matchedTitle: 'Solo Leveling',
        matchedBy: 'title',
        confidence: 'exact',
        genres: ['Action', 'Fantasy'],
        tags: [{ name: 'Isekai', rank: 82 }],
      },
    });
    expect(item!.aiData.originalTitle).toBe('Ore dake Level Up na Ken');
    expect(item!.trackingData).toMatchObject({
      status: 'Sin empezar',
      currentSeason: 1,
      totalSeasons: 1,
      totalEpisodesInSeason: 12,
    });
    expect(translateSynopsis).not.toHaveBeenCalled();

    const { query, variables } = lastRequest();
    expect(variables).toEqual({ search: 'Solo Leveling', perPage: 12 });
    expect(query).not.toContain('type: $type');
  });

  it('maps a Korean MANGA to Manhwa and strips the manhwa suffix from the query', async () => {
    postGraphQL.mockResolvedValue(
      payload([
        node({
          id: 105398,
          type: 'MANGA',
          format: 'MANGA',
          countryOfOrigin: 'KR',
          episodes: null,
          chapters: 179,
          seasonYear: null,
          startDate: null,
          description: 'Sung Jinwoo gets a second chance.',
          popularity: 291_467,
        }),
      ]),
    );

    const item = await searchAniListMediaForAdd('Solo Leveling manhwa');

    expect(item!.aiData.mediaType).toBe('Manhwa');
    expect(item!.aiData.totalContent).toBe('179 Capítulos');
    expect(item!.aiData.anilist?.id).toBe(105398);
    expect(item!.trackingData.totalEpisodesInSeason).toBe(179);

    const { query, variables } = lastRequest();
    expect(variables).toEqual({ search: 'Solo Leveling', perPage: 12, type: 'MANGA' });
    expect(query).toContain('type: $type');
  });

  it('maps a Japanese MANGA to Manga', async () => {
    postGraphQL.mockResolvedValue(
      payload([
        node({
          id: 2,
          type: 'MANGA',
          format: 'MANGA',
          countryOfOrigin: 'JP',
          english: 'Berserk',
          romaji: 'Berserk',
          chapters: 374,
          popularity: 500_000,
        }),
      ]),
    );

    const item = await searchAniListMediaForAdd('Berserk');

    expect(item!.aiData.mediaType).toBe('Manga');
    expect(item!.aiData.totalContent).toBe('374 Capítulos');
  });

  it('maps an anime MOVIE to Pelicula with duration and no AniList link', async () => {
    postGraphQL.mockResolvedValue(
      payload([
        node({
          id: 3,
          format: 'MOVIE',
          english: 'Demon Slayer: Mugen Train',
          romaji: 'Kimetsu no Yaiba Movie: Mugen Train',
          episodes: null,
          duration: 117,
          seasonYear: null,
          startDate: { year: 2020, month: 10, day: 16 },
          popularity: 200_000,
        }),
      ]),
    );

    const item = await searchAniListMediaForAdd('Demon Slayer Mugen Train');

    expect(item!.aiData.mediaType).toBe('Pelicula');
    expect(item!.aiData.totalContent).toBe('Duración 1h 57m');
    expect(item!.aiData.anilist).toBeUndefined();
    expect(item!.trackingData.totalSeasons).toBe(0);
    expect(item!.trackingData.totalEpisodesInSeason).toBe(0);
  });

  it('rejects an obscure exact-title namesake (low popularity)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    postGraphQL.mockResolvedValue(
      payload([
        node({
          id: 4,
          type: 'MANGA',
          format: 'MANGA',
          english: 'Fight Club',
          romaji: 'Fight Club',
          episodes: null,
          chapters: 12,
          popularity: 353,
        }),
      ]),
    );

    const item = await searchAniListMediaForAdd('Fight Club');

    expect(item).toBeNull();
    expect(translateSynopsis).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('rejects a weak partial title match such as "Alien Nine" for "Alien"', async () => {
    postGraphQL.mockResolvedValue(
      payload([
        node({
          id: 5,
          format: 'OVA',
          english: 'Alien Nine',
          romaji: 'Alien Nine',
          popularity: 20_863,
        }),
      ]),
    );

    expect(await searchAniListMediaForAdd('Alien')).toBeNull();
  });

  it('skips adult entries and non-library formats', async () => {
    postGraphQL.mockResolvedValue(
      payload([
        node({ id: 6, english: 'Solo Leveling', isAdult: true, popularity: 900_000 }),
        node({ id: 7, english: 'Solo Leveling', format: 'MUSIC', popularity: 900_000 }),
      ]),
    );

    expect(await searchAniListMediaForAdd('Solo Leveling')).toBeNull();
  });

  it('prefers the more popular entry when exact titles tie', async () => {
    postGraphQL.mockResolvedValue(
      payload([
        node({ id: 8, type: 'MANGA', format: 'MANGA', popularity: 291_467, episodes: null, chapters: 179 }),
        node({ id: 9, type: 'ANIME', format: 'TV', popularity: 471_063 }),
      ]),
    );

    const item = await searchAniListMediaForAdd('Solo Leveling');

    expect(item!.aiData.mediaType).toBe('Anime');
    expect(item!.aiData.anilist?.id).toBe(9);
  });

  it('translates the synopsis when an API key is available and keeps English on failure', async () => {
    postGraphQL.mockResolvedValue(payload([node()]));
    translateSynopsis.mockResolvedValueOnce('Cuando un cazador débil despierta, todo cambia.');

    const translated = await searchAniListMediaForAdd('Solo Leveling', { apiKey: 'key-1' });
    expect(translated!.aiData.synopsis).toBe('Cuando un cazador débil despierta, todo cambia.');
    expect(translateSynopsis).toHaveBeenCalledWith(
      'When a weak hunter awakens, everything changes.',
      'key-1',
    );

    translateSynopsis.mockResolvedValueOnce(null);
    const fallback = await searchAniListMediaForAdd('Solo Leveling', { apiKey: 'key-1' });
    expect(fallback!.aiData.synopsis).toBe('When a weak hunter awakens, everything changes.');
  });

  it('skips translation when the caller disables it', async () => {
    postGraphQL.mockResolvedValue(payload([node()]));

    const item = await searchAniListMediaForAdd('Solo Leveling', {
      apiKey: 'key-1',
      translate: false,
    });

    expect(translateSynopsis).not.toHaveBeenCalled();
    expect(item!.aiData.synopsis).toBe('When a weak hunter awakens, everything changes.');
  });

  it('matches a multi-word query when the canonical title inserts extra words', async () => {
    postGraphQL.mockResolvedValue(
      payload([
        node({
          id: 10,
          english: 'Demon Slayer: Kimetsu no Yaiba Mugen Train Arc',
          romaji: 'Kimetsu no Yaiba: Mugen Train Arc',
          episodes: 7,
          popularity: 374_468,
        }),
        node({
          id: 11,
          format: 'MOVIE',
          english: 'Demon Slayer -Kimetsu no Yaiba- The Movie: Mugen Train',
          romaji: 'Kimetsu no Yaiba Movie: Mugen Train',
          episodes: null,
          duration: 117,
          popularity: 523_247,
        }),
      ]),
    );

    const item = await searchAniListMediaForAdd('Demon Slayer Mugen Train');

    expect(item!.aiData.mediaType).toBe('Pelicula');
    expect(item!.aiData.anilist).toBeUndefined();
  });

  it('restricts the lookup by type hint and prefers Korean entries for Manhwa', async () => {
    postGraphQL.mockResolvedValue(
      payload([
        node({
          id: 12,
          type: 'MANGA',
          format: 'MANGA',
          countryOfOrigin: 'JP',
          english: 'Same Title',
          romaji: 'Same Title',
          popularity: 50_000,
        }),
        node({
          id: 13,
          type: 'MANGA',
          format: 'MANGA',
          countryOfOrigin: 'KR',
          english: 'Same Title',
          romaji: 'Same Title',
          popularity: 40_000,
        }),
      ]),
    );

    const item = await searchAniListMediaForAdd('Same Title', { typeHint: 'Manhwa' });

    expect(item!.aiData.mediaType).toBe('Manhwa');
    expect(item!.aiData.anilist?.id).toBe(13);
    expect(lastRequest().variables).toEqual({ search: 'Same Title', perPage: 12, type: 'MANGA' });
  });

  it('returns null on network failure so the caller can fall back to Gemini', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    postGraphQL.mockRejectedValueOnce(new Error('offline'));

    expect(await searchAniListMediaForAdd('Solo Leveling')).toBeNull();
    warn.mockRestore();
  });

  it('ignores an empty query without hitting AniList', async () => {
    expect(await searchAniListMediaForAdd('   ')).toBeNull();
    expect(postGraphQL).not.toHaveBeenCalled();
  });

  it('keeps the suffix hint as a type filter for anime searches', async () => {
    postGraphQL.mockResolvedValue(payload([node()]));

    await searchAniListMediaForAdd('Solo Leveling anime');

    expect(lastRequest().variables).toEqual({ search: 'Solo Leveling', perPage: 12, type: 'ANIME' });
  });

  it('keeps only movies when the caller searches for a Pelicula', async () => {
    postGraphQL.mockResolvedValue(
      payload([
        node({ id: 20, format: 'TV', popularity: 900_000 }),
        node({
          id: 21,
          format: 'MOVIE',
          english: 'Solo Leveling: ReAwakening',
          romaji: 'Ore dake Level Up na Ken Movie',
          episodes: null,
          duration: 120,
          popularity: 40_000,
        }),
      ]),
    );

    const item = await searchAniListMediaForAdd('Solo Leveling', { onlyMovies: true });

    expect(item!.aiData.anilist).toBeUndefined();
    expect(item!.aiData.mediaType).toBe('Pelicula');
    expect(item!.aiData.totalContent).toBe('Duración 2h');
    expect(lastRequest().variables).toEqual({ search: 'Solo Leveling', perPage: 12, type: 'ANIME' });
  });

  it('returns null when a movie-only search finds no movie', async () => {
    postGraphQL.mockResolvedValue(payload([node({ id: 22, format: 'TV' })]));

    expect(await searchAniListMediaForAdd('Solo Leveling', { onlyMovies: true })).toBeNull();
  });
});
