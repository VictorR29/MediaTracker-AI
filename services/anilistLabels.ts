/*
 * Project: MediaTracker AI
 * Copyright (C) 2026 Victor Ramones
 * Licensed under the GNU General Public License v3.0
 */
import type { AniListMediaStatus } from '../types';

/**
 * Spanish badge labels shared by every AniList write path. The deck translates
 * FINISHED/RELEASING the same way, and AiringBlock uses the remaining three, so
 * a card's status badge stays consistent with the rest of the UI.
 */
export const ANILIST_STATUS_LABEL: Record<AniListMediaStatus, string> = {
  FINISHED: 'Finalizado',
  RELEASING: 'En emisión',
  NOT_YET_RELEASED: 'Próximamente',
  HIATUS: 'En pausa',
  CANCELLED: 'Cancelada',
};
