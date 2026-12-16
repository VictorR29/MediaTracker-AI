import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AniListAiringSnapshot, AniListData, MediaItem } from '../../types';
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

    expect(fetchAiringSnapshots).toHaveBeenCalledWith([42]);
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

    it('invents no count when AniList reports none (ongoing work)', async () => {
      fetchAiringSnapshots.mockResolvedValue(
        new Map([[42, makeDetails({ snapshot: makeAiring({ totalEpisodes: null }) })]]),
      );
      const item = makeItem({ anilist: makeAniList({ id: 42 }), totalContent: '' });

      const result = await refreshAniListMedia(item);

      expect(result.updatedData.totalContent).toBeUndefined();
      expect(result.updatedTracking).toBeUndefined();
    });
  });
});
