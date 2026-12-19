import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AniListAiringSnapshot, AniListData, AniListSeason, MediaItem } from '../../types';
import type { AiringDetails, MatchResult } from '../anilistService';

const fetchAiringSnapshots = vi.fn();
const resolveAniListMatch = vi.fn();

vi.mock('../anilistService', async importOriginal => {
  const actual = await importOriginal<typeof import('../anilistService')>();
  return {
    ...actual,
    fetchAiringSnapshots: (...args: unknown[]) => fetchAiringSnapshots(...args),
    resolveAniListMatch: (...args: unknown[]) => resolveAniListMatch(...args),
  };
});

import { refreshAniListMedia } from '../anilistRefresh';

// --- Fixtures -----------------------------------------------------------------

const NOW = 1_700_000_000_000;

const makeAiring = (overrides: Partial<AniListAiringSnapshot> = {}): AniListAiringSnapshot => ({
  status: 'RELEASING',
  isAiring: true,
  nextEpisode: 5,
  nextAiringAt: NOW,
  totalEpisodes: 12,
  fetchedAt: NOW,
  ...overrides,
});

const makeAniList = (overrides: Partial<AniListData> & { id: number }): AniListData => ({
  matchedTitle: `AniList ${overrides.id}`,
  matchedBy: 'title',
  confidence: 'exact',
  resolvedAt: NOW,
  tags: [],
  ...overrides,
});

const makeItem = (overrides: Partial<MediaItem['aiData']> = {}): MediaItem => ({
  id: 'item-1',
  createdAt: 0,
  aiData: {
    title: 'Solo Leveling',
    mediaType: 'Anime',
    synopsis: 'A synopsis.',
    genres: [],
    status: '',
    totalContent: '',
    coverDescription: '',
    ...overrides,
  },
  trackingData: {
    status: 'Viendo/Leyendo',
    currentSeason: 1,
    totalSeasons: 1,
    watchedEpisodes: 0,
    totalEpisodesInSeason: 12,
    emotionalTags: [],
    favoriteCharacters: [],
    rating: '',
    comment: '',
  },
});

const makeDetails = (overrides: Partial<AiringDetails> = {}): AiringDetails => ({
  snapshot: makeAiring(),
  meta: { genres: ['Action', 'Fantasy'], tags: [], coverImage: 'https://img.example/cover.jpg' },
  ...overrides,
});

describe('refreshAniListMedia', () => {
  beforeEach(() => {
    fetchAiringSnapshots.mockReset();
    resolveAniListMatch.mockReset();
  });

  it('does nothing for a media type AniList does not cover', async () => {
    const result = await refreshAniListMedia(makeItem({ mediaType: 'Pelicula' }));

    expect(result).toEqual({ updatedData: {}, hasChanges: false });
    expect(resolveAniListMatch).not.toHaveBeenCalled();
    expect(fetchAiringSnapshots).not.toHaveBeenCalled();
  });

  it('refreshes status, genres, cover and snapshot for a linked item', async () => {
    fetchAiringSnapshots.mockResolvedValue(new Map([[42, makeDetails()]]));
    const item = makeItem({
      anilist: makeAniList({ id: 42 }),
      status: 'Finalizado',
    });

    const result = await refreshAniListMedia(item);

    expect(fetchAiringSnapshots).toHaveBeenCalledWith([42], { includeSeasons: true });
    expect(result.hasChanges).toBe(true);
    expect(result.updatedData.status).toBe('En emisión');
    expect(result.updatedData.genres).toEqual(['Action', 'Fantasy']);
    expect(result.updatedData.coverImage).toBe('https://img.example/cover.jpg');
    expect(result.updatedData.anilist?.airing?.nextEpisode).toBe(5);
  });

  it('never overwrites an existing cover or identical fields', async () => {
    fetchAiringSnapshots.mockResolvedValue(new Map([[42, makeDetails()]]));
    const item = makeItem({
      anilist: makeAniList({ id: 42 }),
      status: 'En emisión',
      genres: ['Action', 'Fantasy'],
      coverImage: 'data:image/png;base64,AAAA',
    });

    const result = await refreshAniListMedia(item);

    expect(result.updatedData.status).toBeUndefined();
    expect(result.updatedData.genres).toBeUndefined();
    expect(result.updatedData.coverImage).toBeUndefined();
    // The fresh snapshot still lands so the card can re-render the airing block.
    expect(result.updatedData.anilist?.airing?.fetchedAt).toBe(NOW);
    expect(result.hasChanges).toBe(true);
  });

  it('matches an unlinked item once and then applies the snapshot', async () => {
    const match: MatchResult = {
      status: 'matched',
      match: makeAniList({ id: 77, matchedTitle: 'Solo Leveling' }),
    };
    resolveAniListMatch.mockResolvedValue(match);
    fetchAiringSnapshots.mockResolvedValue(new Map([[77, makeDetails()]]));
    const item = makeItem({ mediaType: 'Manhwa' });

    const result = await refreshAniListMedia(item);

    expect(resolveAniListMatch).toHaveBeenCalledWith(item);
    expect(fetchAiringSnapshots).toHaveBeenCalledWith([77]);
    expect(result.updatedData.anilist?.id).toBe(77);
    expect(result.updatedData.status).toBe('En emisión');
  });

  it('returns no changes when an unlinked item has no AniList match', async () => {
    resolveAniListMatch.mockResolvedValue({ status: 'not_found' });
    const item = makeItem();

    const result = await refreshAniListMedia(item);

    expect(result).toEqual({ updatedData: {}, hasChanges: false });
    expect(fetchAiringSnapshots).not.toHaveBeenCalled();
  });

  it('returns no changes when AniList answers without that entry', async () => {
    fetchAiringSnapshots.mockResolvedValue(new Map());
    const item = makeItem({ anilist: makeAniList({ id: 42 }) });

    const result = await refreshAniListMedia(item);

    expect(result).toEqual({ updatedData: {}, hasChanges: false });
  });

  describe('app season layout', () => {
    const finished = (totalEpisodes: number) =>
      makeDetails({
        snapshot: makeAiring({ status: 'FINISHED', isAiring: false, nextEpisode: undefined, totalEpisodes }),
      });

    it('updates the season row of the app template in place', async () => {
      fetchAiringSnapshots.mockResolvedValue(new Map([[42, finished(24)]]));
      const item = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '1 Temporadas\n- Temporada 1: 12 Caps',
      });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe('1 Temporadas\n- Temporada 1: 24 Caps');
      expect(result.updatedTracking).toEqual({ totalEpisodesInSeason: 24 });
    });

    it('shows released/total in the season row while airing', async () => {
      // Default snapshot: RELEASING, nextEpisode 5 -> 4 aired, totalEpisodes 12.
      fetchAiringSnapshots.mockResolvedValue(new Map([[42, makeDetails()]]));
      const item = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '1 Temporadas\n- Temporada 1: 3/12 Caps (En emisión)',
      });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe('1 Temporadas\n- Temporada 1: 4/12 Caps (En emisión)');
    });

    it('shows an unknown total while airing when AniList has no episode count', async () => {
      fetchAiringSnapshots.mockResolvedValue(
        new Map([[42, makeDetails({ snapshot: makeAiring({ totalEpisodes: null, nextEpisode: 8 }) })]]),
      );
      const item = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '1 Temporadas\n- Temporada 1: 2/? Caps (En emisión)',
      });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe('1 Temporadas\n- Temporada 1: 7/? Caps (En emisión)');
    });

    it('keeps announced seasons and line endings', async () => {
      fetchAiringSnapshots.mockResolvedValue(new Map([[42, finished(24)]]));
      const item = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '1 Temporadas\r\n- Temporada 1: 12 Caps\r\nTemporada 2 Anunciada:\r\n- Estreno: 2027',
      });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe(
        '1 Temporadas\r\n- Temporada 1: 24 Caps\r\nTemporada 2 Anunciada:\r\n- Estreno: 2027',
      );
    });

    it('preserves a layout that describes several seasons even for a single-entry item', async () => {
      fetchAiringSnapshots.mockResolvedValue(new Map([[42, finished(24)]]));
      const layout = '2 Temporadas\n- Temporada 1: 12 Caps\n- Temporada 2: 12 Caps';
      const item = makeItem({ anilist: makeAniList({ id: 42 }), totalContent: layout });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBeUndefined();
      expect(result.updatedTracking).toEqual({ totalEpisodesInSeason: 24 });
    });

    it('preserves a season row for another season', async () => {
      fetchAiringSnapshots.mockResolvedValue(new Map([[42, finished(24)]]));
      const layout = '- Temporada 2: 12 Caps';
      const item = makeItem({ anilist: makeAniList({ id: 42 }), totalContent: layout });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBeUndefined();
    });

    it('updates the count of a legacy one-line season summary', async () => {
      fetchAiringSnapshots.mockResolvedValue(new Map([[42, finished(24)]]));
      const item = makeItem({ anilist: makeAniList({ id: 42 }), totalContent: '1 Temporada, 12 Caps' });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe('1 Temporada, 24 Caps');
    });

    it('fills a header-only season count with the declared episodes', async () => {
      fetchAiringSnapshots.mockResolvedValue(new Map([[42, finished(24)]]));
      const item = makeItem({ anilist: makeAniList({ id: 42 }), totalContent: '1 Temporada' });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe('1 Temporadas\n- Temporada 1: 24 Caps');
    });

    it('updates a legacy count with an episode-length note in place', async () => {
      fetchAiringSnapshots.mockResolvedValue(new Map([[42, finished(24)]]));
      const item = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '12 Episodios, 23-25 min por episodio',
      });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe('24 Episodios, 23-25 min por episodio');
    });

    it('updates a colon one-line season summary in place', async () => {
      fetchAiringSnapshots.mockResolvedValue(new Map([[42, finished(24)]]));
      const item = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '1 Temporada: 12 Caps',
      });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe('1 Temporada: 24 Caps');
    });

    it('updates a "de" one-line season summary in place', async () => {
      fetchAiringSnapshots.mockResolvedValue(new Map([[42, finished(24)]]));
      const item = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '1 Temporada de 12 episodios',
      });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe('1 Temporada de 24 episodios');
    });

    it('updates a parenthesized one-season summary in place', async () => {
      fetchAiringSnapshots.mockResolvedValue(new Map([[42, finished(24)]]));
      const item = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '1 Temporada (12 episodios)',
      });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe('1 Temporada (24 episodios)');
    });

    it('adds the airing status to a parenthesized summary when the entry airs', async () => {
      fetchAiringSnapshots.mockResolvedValue(new Map([[42, makeDetails()]]));
      const item = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '1 Temporada (12 episodios)',
      });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe(
        '1 Temporada (4/12 episodios) (En emisión)',
      );
    });

    it('updates a one-line count that carries a fraction or airing status', async () => {
      fetchAiringSnapshots.mockResolvedValue(new Map([[42, makeDetails()]]));
      const item = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '5/? episodios (En emisión)',
      });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe('4/12 episodios (En emisión)');
    });

    it('drops a stale airing suffix from a one-line count when finished', async () => {
      fetchAiringSnapshots.mockResolvedValue(new Map([[42, finished(24)]]));
      const item = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '12 episodios (En emisión)',
      });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe('24 episodios');
    });

    it('updates a parenthesized duration note in place', async () => {
      fetchAiringSnapshots.mockResolvedValue(new Map([[42, finished(24)]]));
      const item = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '12 Episodios (23-25 min por episodio)',
      });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe(
        '24 Episodios (23-25 min por episodio)',
      );
    });

    it('replaces the placeholder older Gemini responses wrote with "?"', async () => {
      fetchAiringSnapshots.mockResolvedValue(new Map([[42, finished(24)]]));
      const item = makeItem({ anilist: makeAniList({ id: 42 }), totalContent: '?' });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe('24 episodios');
    });
  });

  describe('franchise season chain', () => {
    const season = (
      number: number,
      status: AniListSeason['status'],
      extra: Partial<AniListSeason> = {},
    ): AniListSeason => ({ id: 100 + number, number, title: `Season ${number}`, status, ...extra });

    const finishedAiring = makeAiring({
      status: 'FINISHED',
      isAiring: false,
      nextEpisode: undefined,
      totalEpisodes: 12,
    });

    it('rebuilds the legacy count+duration line into the season chain keeping the duration', async () => {
      fetchAiringSnapshots.mockResolvedValue(
        new Map([
          [
            42,
            makeDetails({
              snapshot: finishedAiring,
              seasons: [season(1, 'FINISHED', { episodes: 12 }), season(2, 'FINISHED', { episodes: 12 })],
            }),
          ],
        ]),
      );
      const item = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '12 Episodios, 23-25 min por episodio',
      });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe(
        '2 Temporadas\n- Temporada 1: 12 Episodios\n- Temporada 2: 12 Episodios\n23-25 min por episodio',
      );
    });

    it('keeps the duration line when regenerating an already expanded chain', async () => {
      fetchAiringSnapshots.mockResolvedValue(
        new Map([
          [
            42,
            makeDetails({
              snapshot: finishedAiring,
              seasons: [season(1, 'FINISHED', { episodes: 12 }), season(2, 'FINISHED', { episodes: 24 })],
            }),
          ],
        ]),
      );
      const item = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '1 Temporadas\n- Temporada 1: 12 Episodios\n23-25 min por episodio',
      });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe(
        '2 Temporadas\n- Temporada 1: 12 Episodios\n- Temporada 2: 24 Episodios\n23-25 min por episodio',
      );
    });

    it('rebuilds a one-season layout when AniList now links a second season', async () => {
      fetchAiringSnapshots.mockResolvedValue(
        new Map([
          [
            42,
            makeDetails({
              snapshot: finishedAiring,
              seasons: [season(1, 'FINISHED', { episodes: 12 }), season(2, 'FINISHED', { episodes: 24 })],
            }),
          ],
        ]),
      );
      const item = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '1 Temporadas\n- Temporada 1: 12 Caps',
      });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe(
        '2 Temporadas\n- Temporada 1: 12 Caps\n- Temporada 2: 24 Caps',
      );
    });

    it('shows airing and announced seasons of the chain', async () => {
      fetchAiringSnapshots.mockResolvedValue(
        new Map([
          [
            42,
            makeDetails({
              snapshot: finishedAiring,
              seasons: [
                season(1, 'FINISHED', { episodes: 12 }),
                season(2, 'RELEASING', { episodes: 24, nextEpisode: 5 }),
                season(3, 'NOT_YET_RELEASED', { startDate: '2027-01-04' }),
              ],
            }),
          ],
        ]),
      );
      const item = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '1 Temporadas\n- Temporada 1: 12 Caps',
      });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe(
        [
          '2 Temporadas',
          '- Temporada 1: 12 Caps',
          '- Temporada 2: 4/24 Caps (En emisión)',
          'Temporada 3 Anunciada:',
          '- Estreno: 2027-01-04',
        ].join('\n'),
      );
    });

    it('expands a one-line count into the season layout when the chain has several seasons', async () => {
      fetchAiringSnapshots.mockResolvedValue(
        new Map([
          [
            42,
            makeDetails({
              snapshot: finishedAiring,
              seasons: [season(1, 'FINISHED', { episodes: 12 }), season(2, 'FINISHED', { episodes: 12 })],
            }),
          ],
        ]),
      );
      const item = makeItem({ anilist: makeAniList({ id: 42 }), totalContent: '12 episodios' });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe(
        '2 Temporadas\n- Temporada 1: 12 episodios\n- Temporada 2: 12 episodios',
      );
    });

    it('never rewrites custom structure text', async () => {
      fetchAiringSnapshots.mockResolvedValue(
        new Map([
          [
            42,
            makeDetails({
              snapshot: finishedAiring,
              seasons: [season(1, 'FINISHED', { episodes: 12 }), season(2, 'FINISHED', { episodes: 24 })],
            }),
          ],
        ]),
      );
      const custom = 'Temporada 1: los 12 primeros\nTemporada 2: pendiente de ver';
      const item = makeItem({ anilist: makeAniList({ id: 42 }), totalContent: custom });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBeUndefined();
    });

    it('rebuilds a colon summary keeping the user unit', async () => {
      fetchAiringSnapshots.mockResolvedValue(
        new Map([
          [
            42,
            makeDetails({
              snapshot: finishedAiring,
              seasons: [season(1, 'FINISHED', { episodes: 12 }), season(2, 'FINISHED', { episodes: 24 })],
            }),
          ],
        ]),
      );
      const item = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '1 Temporada: 12 Episodios',
      });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe(
        '2 Temporadas\n- Temporada 1: 12 Episodios\n- Temporada 2: 24 Episodios',
      );
    });

    it('rebuilds a parenthesized summary keeping the user unit', async () => {
      fetchAiringSnapshots.mockResolvedValue(
        new Map([
          [
            42,
            makeDetails({
              snapshot: finishedAiring,
              seasons: [season(1, 'FINISHED', { episodes: 12 }), season(2, 'FINISHED', { episodes: 24 })],
            }),
          ],
        ]),
      );
      const item = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '1 Temporada (12 episodios)',
      });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe(
        '2 Temporadas\n- Temporada 1: 12 episodios\n- Temporada 2: 24 episodios',
      );
    });

    it('keeps a parenthesized duration note when expanding the structure', async () => {
      fetchAiringSnapshots.mockResolvedValue(
        new Map([
          [
            42,
            makeDetails({
              snapshot: finishedAiring,
              seasons: [season(1, 'FINISHED', { episodes: 12 }), season(2, 'FINISHED', { episodes: 12 })],
            }),
          ],
        ]),
      );
      const item = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '12 Episodios (23-25 min por episodio)',
      });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe(
        '2 Temporadas\n- Temporada 1: 12 Episodios\n- Temporada 2: 12 Episodios\n23-25 min por episodio',
      );
    });

    it('rebuilds the "?" placeholder into the chain layout', async () => {
      fetchAiringSnapshots.mockResolvedValue(
        new Map([
          [
            42,
            makeDetails({
              snapshot: finishedAiring,
              seasons: [season(1, 'FINISHED', { episodes: 12 }), season(2, 'FINISHED', { episodes: 24 })],
            }),
          ],
        ]),
      );
      const item = makeItem({ anilist: makeAniList({ id: 42 }), totalContent: '?' });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe(
        '2 Temporadas\n- Temporada 1: 12 Caps\n- Temporada 2: 24 Caps',
      );
    });

    it('recognizes a lone row holding a paused count or an unknown count', async () => {
      const details = makeDetails({
        snapshot: finishedAiring,
        seasons: [season(1, 'FINISHED', { episodes: 12 }), season(2, 'FINISHED', { episodes: 24 })],
      });

      fetchAiringSnapshots.mockResolvedValue(new Map([[42, details]]));
      const paused = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '- Temporada 1: 12 Caps (En pausa)',
      });
      const pausedResult = await refreshAniListMedia(paused);
      expect(pausedResult.updatedData.totalContent).toBe(
        '2 Temporadas\n- Temporada 1: 12 Caps\n- Temporada 2: 24 Caps',
      );

      fetchAiringSnapshots.mockResolvedValue(new Map([[42, details]]));
      const unknown = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '- Temporada 1: ? Caps',
      });
      const unknownResult = await refreshAniListMedia(unknown);
      expect(unknownResult.updatedData.totalContent).toBe(
        '2 Temporadas\n- Temporada 1: 12 Caps\n- Temporada 2: 24 Caps',
      );
    });

    it('never rewrites a header layout whose rows carry custom notes', async () => {
      fetchAiringSnapshots.mockResolvedValue(
        new Map([
          [
            42,
            makeDetails({
              snapshot: finishedAiring,
              seasons: [season(1, 'FINISHED', { episodes: 12 }), season(2, 'FINISHED', { episodes: 24 })],
            }),
          ],
        ]),
      );
      const custom = '2 Temporadas\n- Temporada 1: los primeros 12\n- Temporada 2: pendiente';
      const item = makeItem({ anilist: makeAniList({ id: 42 }), totalContent: custom });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBeUndefined();
    });

    it('takes the progress denominator from the current season of the chain', async () => {
      fetchAiringSnapshots.mockResolvedValue(
        new Map([
          [
            42,
            makeDetails({
              snapshot: finishedAiring,
              seasons: [season(1, 'FINISHED', { episodes: 12 }), season(2, 'FINISHED', { episodes: 24 })],
            }),
          ],
        ]),
      );
      const item = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '2 Temporadas\n- Temporada 1: 12 Caps\n- Temporada 2: 24 Caps',
      });
      item.trackingData = { ...item.trackingData, currentSeason: 2, totalSeasons: 2, totalEpisodesInSeason: 12 };

      const result = await refreshAniListMedia(item);

      expect(result.updatedTracking).toEqual({ totalEpisodesInSeason: 24 });
    });

    it('rebuilds a legacy one-line summary when the chain now has several seasons', async () => {
      fetchAiringSnapshots.mockResolvedValue(
        new Map([
          [
            42,
            makeDetails({
              snapshot: finishedAiring,
              seasons: [season(1, 'FINISHED', { episodes: 12 }), season(2, 'FINISHED', { episodes: 24 })],
            }),
          ],
        ]),
      );
      const item = makeItem({ anilist: makeAniList({ id: 42 }), totalContent: '1 Temporada, 12 Caps' });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe(
        '2 Temporadas\n- Temporada 1: 12 Caps\n- Temporada 2: 24 Caps',
      );
    });

    it('rebuilds a bare season header and old list layout, keeping movie notes', async () => {
      const details = makeDetails({
        snapshot: finishedAiring,
        seasons: [season(1, 'FINISHED', { episodes: 12 }), season(2, 'FINISHED', { episodes: 24 })],
      });

      fetchAiringSnapshots.mockResolvedValue(new Map([[42, details]]));
      const bare = makeItem({ anilist: makeAniList({ id: 42 }), totalContent: '1 Temporada' });
      const bareResult = await refreshAniListMedia(bare);
      expect(bareResult.updatedData.totalContent).toBe(
        '2 Temporadas\n- Temporada 1: 12 Caps\n- Temporada 2: 24 Caps',
      );

      fetchAiringSnapshots.mockResolvedValue(new Map([[42, details]]));
      const oldLayout = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: "1 Temporadas:\nTemporada 1: 12 Caps\n1 Película ('Mugen Train')",
      });
      const oldResult = await refreshAniListMedia(oldLayout);
      expect(oldResult.updatedData.totalContent).toBe(
        "2 Temporadas\n- Temporada 1: 12 Caps\n- Temporada 2: 24 Caps\n1 Película ('Mugen Train')",
      );
    });

    it('adopts the chain season count while the tracking is still untouched', async () => {
      fetchAiringSnapshots.mockResolvedValue(
        new Map([
          [
            42,
            makeDetails({
              snapshot: finishedAiring,
              seasons: [season(1, 'FINISHED', { episodes: 12 }), season(2, 'FINISHED', { episodes: 24 })],
            }),
          ],
        ]),
      );
      const item = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '1 Temporadas\n- Temporada 1: 12 Caps',
      });

      const result = await refreshAniListMedia(item);

      expect(result.updatedTracking).toMatchObject({ totalSeasons: 2 });
    });

    it('raises the season count for an in-progress work when a new season exists', async () => {
      fetchAiringSnapshots.mockResolvedValue(
        new Map([
          [
            42,
            makeDetails({
              snapshot: finishedAiring,
              seasons: [season(1, 'FINISHED', { episodes: 12 }), season(2, 'FINISHED', { episodes: 24 })],
            }),
          ],
        ]),
      );
      const base = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '1 Temporadas\n- Temporada 1: 12 Caps',
      });
      const started = {
        ...base,
        trackingData: { ...base.trackingData, watchedEpisodes: 12, totalEpisodesInSeason: 12 },
      };

      const result = await refreshAniListMedia(started);

      expect(result.updatedTracking).toMatchObject({ totalSeasons: 2 });
      expect(result.updatedData.totalContent).toBe(
        '2 Temporadas\n- Temporada 1: 12 Caps\n- Temporada 2: 24 Caps',
      );
    });

    it('never lowers a larger user-set season count', async () => {
      fetchAiringSnapshots.mockResolvedValue(
        new Map([
          [
            42,
            makeDetails({
              snapshot: finishedAiring,
              seasons: [season(1, 'FINISHED', { episodes: 12 }), season(2, 'FINISHED', { episodes: 24 })],
            }),
          ],
        ]),
      );
      const base = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '5 Temporadas\n- Temporada 1: 12 Caps',
      });
      const planned = {
        ...base,
        trackingData: { ...base.trackingData, totalSeasons: 5 },
      };

      const result = await refreshAniListMedia(planned);

      expect(result.updatedTracking).toBeUndefined();
    });

    it('moves a completed work to the new season when the chain reports one', async () => {
      fetchAiringSnapshots.mockResolvedValue(
        new Map([
          [
            42,
            makeDetails({
              snapshot: finishedAiring,
              seasons: [season(1, 'FINISHED', { episodes: 12 }), season(2, 'FINISHED', { episodes: 24 })],
            }),
          ],
        ]),
      );
      const base = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '1 Temporadas\n- Temporada 1: 12 Caps',
      });
      const completed = {
        ...base,
        trackingData: {
          ...base.trackingData,
          status: 'Completado' as const,
          watchedEpisodes: 12,
          totalEpisodesInSeason: 12,
        },
      };

      const result = await refreshAniListMedia(completed);

      expect(result.updatedTracking).toMatchObject({
        totalSeasons: 2,
        currentSeason: 2,
        watchedEpisodes: 0,
        accumulated_consumption: 12,
        status: 'Sin empezar',
      });
    });

    it('falls back to the entry count when the chain cannot be resolved', async () => {
      fetchAiringSnapshots.mockResolvedValue(
        new Map([[42, makeDetails({ snapshot: finishedAiring, seasons: null })]]),
      );
      const item = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '1 Temporadas\n- Temporada 1: 8 Caps',
      });
      item.trackingData = { ...item.trackingData, totalEpisodesInSeason: 8 };

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe('1 Temporadas\n- Temporada 1: 12 Caps');
      expect(result.updatedTracking).toEqual({ totalEpisodesInSeason: 12 });
    });
  });

  describe('episode/chapter count', () => {
    it('fills an empty structure and the progress denominator for a single entry', async () => {
      fetchAiringSnapshots.mockResolvedValue(new Map([[42, makeDetails()]]));
      const item = makeItem({ anilist: makeAniList({ id: 42 }), totalContent: '' });
      item.trackingData = { ...item.trackingData, totalEpisodesInSeason: 0 };

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe('12 episodios');
      expect(result.updatedTracking).toEqual({ totalEpisodesInSeason: 12 });
      expect(result.hasChanges).toBe(true);
    });

    it('rewrites a stale one-line count and keeps its unit', async () => {
      fetchAiringSnapshots.mockResolvedValue(new Map([[42, makeDetails()]]));
      const item = makeItem({ anilist: makeAniList({ id: 42 }), totalContent: '24 episodios' });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe('12 episodios');
    });

    it('leaves a multi-season structure untouched', async () => {
      fetchAiringSnapshots.mockResolvedValue(new Map([[42, makeDetails()]]));
      const item = makeItem({
        anilist: makeAniList({ id: 42 }),
        totalContent: '2 Temporadas\n- Temporada 1: 12 Caps',
      });
      item.trackingData = { ...item.trackingData, currentSeason: 2, totalSeasons: 2 };

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBeUndefined();
      expect(result.updatedTracking).toBeUndefined();
    });

    it('leaves a free-form structure the user wrote untouched', async () => {
      fetchAiringSnapshots.mockResolvedValue(new Map([[42, makeDetails()]]));
      const item = makeItem({ anilist: makeAniList({ id: 42 }), totalContent: '3 OVAs + 12 caps' });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBeUndefined();
    });

    it('never shrinks the count below the episodes already watched', async () => {
      fetchAiringSnapshots.mockResolvedValue(new Map([[42, makeDetails()]]));
      const item = makeItem({ anilist: makeAniList({ id: 42 }), totalContent: '' });
      item.trackingData = { ...item.trackingData, watchedEpisodes: 20, totalEpisodesInSeason: 24 };

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBeUndefined();
      expect(result.updatedTracking).toBeUndefined();
    });

    it('uses chapters for manga', async () => {
      fetchAiringSnapshots.mockResolvedValue(
        new Map([[42, makeDetails({ meta: { genres: [], tags: [], chapters: 201 } })]]),
      );
      const item = makeItem({ anilist: makeAniList({ id: 42 }), mediaType: 'Manga', totalContent: '' });
      item.trackingData = { ...item.trackingData, totalEpisodesInSeason: 0 };

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe('201 Capítulos');
      expect(result.updatedTracking).toEqual({ totalEpisodesInSeason: 201 });
    });

    it('rewrites a stale chapter count keeping the user unit', async () => {
      fetchAiringSnapshots.mockResolvedValue(
        new Map([[42, makeDetails({ meta: { genres: [], tags: [], chapters: 201 } })]]),
      );
      const item = makeItem({
        anilist: makeAniList({ id: 42 }),
        mediaType: 'Manga',
        totalContent: '150 Capítulos',
      });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe('201 Capítulos');
    });

    it('invents no count when a finished entry reports no episodes', async () => {
      fetchAiringSnapshots.mockResolvedValue(
        new Map([[42, makeDetails({ snapshot: makeAiring({ status: 'FINISHED', isAiring: false, nextEpisode: undefined, totalEpisodes: null }) })]]),
      );
      const item = makeItem({ anilist: makeAniList({ id: 42 }), totalContent: '' });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBeUndefined();
      expect(result.updatedTracking).toBeUndefined();
    });

    it('writes the aired count with an unknown total for an ongoing entry', async () => {
      fetchAiringSnapshots.mockResolvedValue(
        new Map([[42, makeDetails({ snapshot: makeAiring({ totalEpisodes: null, nextEpisode: 5 }) })]]),
      );
      const item = makeItem({ anilist: makeAniList({ id: 42 }), totalContent: '' });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBe('4/? episodios (En emisión)');
      expect(result.updatedTracking).toBeUndefined();
    });
  });
});
