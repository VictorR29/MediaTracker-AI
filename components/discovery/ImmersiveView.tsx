import React, { useRef, useMemo, useEffect, useLayoutEffect, useCallback } from 'react';
import { motion, animate, useMotionValue, useSpring, useTransform, useReducedMotion } from 'framer-motion';
import type { PanInfo } from 'framer-motion';
import { getColorData } from './constants';
import { formatCardMeta } from './deck';
import type { AiDeckCard, AniListDeckCard, DeckCard } from './types';
import { AniListCard, GenerativeCard, LoadingCard, NoResultsCard, EndCard, InfoSheet, PosterCard } from './DiscoveryCards';
import { Sparkles, ArrowLeft, ChevronDown, ChevronUp } from 'lucide-react';

export interface ImmersiveViewProps {
  recommendations: DeckCard[];
  currentIndex: number;
  onSetCurrentIndex: (index: number | ((prev: number) => number)) => void;
  isLoading: boolean;
  selectedMood: string | null;
  onSelectRecommendation: (title: string, type: string) => void;
  onAddAniList?: (card: AniListDeckCard) => Promise<void> | void;
  onAddSerie?: (card: AiDeckCard) => Promise<void> | void;
  isExhausted?: boolean;
  onLoadMore: () => void;
  onGoBack: () => void;
}

const ImmersiveViewInner: React.FC<ImmersiveViewProps> = ({
  recommendations,
  currentIndex,
  onSetCurrentIndex,
  isLoading,
  selectedMood,
  onSelectRecommendation,
  onAddAniList,
  onAddSerie,
  isExhausted = false,
  onLoadMore,
  onGoBack,
}) => {
  const [isInfoOpen, setIsInfoOpen] = React.useState(false);
  const [isAdding, setIsAdding] = React.useState(false);

  const prefersReducedMotion = useReducedMotion();

  const cardRef = useRef<HTMLDivElement>(null);
  const isDraggingRef = useRef(false);
  const busyRef = useRef(false);
  const cardRectRef = useRef<DOMRect | null>(null);
  // Where the current gesture started. A click is emitted after a swipe too, so
  // the click alone cannot tell a tap from the release of a drag.
  const pointerStartRef = useRef<{ x: number; y: number } | null>(null);

  // One source of truth for the gesture: the card, its rotation and its opacity
  // all derive from the same vertical offset instead of three imperative writes.
  const dragY = useMotionValue(0);
  const cardRotate = useTransform(dragY, [-600, 0, 600], [12, 0, -12]);
  const cardOpacity = useTransform(dragY, [-900, -600, 0, 600, 900], [0, 0.6, 1, 0.6, 0]);

  // Pointer tilt stays out of React entirely: no state, no re-render per move.
  const tiltRawX = useMotionValue(0);
  const tiltRawY = useMotionValue(0);
  const tiltX = useSpring(tiltRawX, { stiffness: 280, damping: 28 });
  const tiltY = useSpring(tiltRawY, { stiffness: 280, damping: 28 });

  const isEndCard = recommendations.length > 0 && currentIndex >= recommendations.length;
  const currentCard = recommendations[currentIndex];
  const isAniListCard = currentCard?.kind === 'anilist';
  // A Serie card hydrated by TVmaze carries an id, so it can be added in one
  // tap exactly like an AniList card. An unhydrated Gemini card can only search.
  const isSerieCard = currentCard?.kind === 'ai' && typeof currentCard.tvmazeId === 'number';
  const canAddDirectly = isAniListCard || isSerieCard;
  // A deck never mixes both sources, so one member is enough to identify it.
  const isAniListDeck = recommendations.some(card => card.kind === 'anilist');
  const cardColors = currentCard ? getColorData(currentCard.title) : { bg: 'from-zinc-700 to-zinc-800', shadow: '#000000' };

  /**
   * `step` is the index delta: +1 advances, -1 goes back. It is deliberately not
   * a swipe direction — the exit path is the opposite of the step, because the
   * next card leaves upwards, so deriving both from one signed number is how
   * `next` turned into `index - 1`.
   */
  const commitSwipe = useCallback(async (step: 1 | -1) => {
    if (busyRef.current) return;
    busyRef.current = true;

    if (prefersReducedMotion) {
      onSetCurrentIndex(prev => prev + step);
    } else {
      // The card leaves along the path the finger already traced.
      await animate(dragY, step > 0 ? -900 : 900, { duration: 0.32, ease: [0.32, 0.72, 0, 1] });
      onSetCurrentIndex(prev => prev + step);
    }

    setIsInfoOpen(false);
    busyRef.current = false;
  }, [onSetCurrentIndex, prefersReducedMotion, dragY]);

  // The offset is reset after the new card has rendered, never before: resetting
  // it in the same tick as the index change painted the outgoing card back in
  // the centre while React had not swapped the content yet.
  useLayoutEffect(() => {
    dragY.set(0);
  }, [currentIndex, dragY]);

  const handleNext = useCallback(() => {
    if (currentIndex >= recommendations.length) return;
    void commitSwipe(1);
  }, [commitSwipe, currentIndex, recommendations.length]);

  const handlePrev = useCallback(() => {
    if (currentIndex <= 0) return;
    void commitSwipe(-1);
  }, [commitSwipe, currentIndex]);

  const snapBack = () => {
    void animate(dragY, 0, { type: 'spring', stiffness: 520, damping: 42 });
  };

  const handleDragEnd = (_event: unknown, info: PanInfo) => {
    isDraggingRef.current = false;

    // A drag started while an earlier swipe was still animating must not leave
    // the card parked at the offset it was released at.
    if (busyRef.current) { snapBack(); return; }

    const FLICK_VELOCITY = 480;
    const TRAVEL = 110;

    // A short, fast flick must advance the deck exactly like a long slow pull,
    // so velocity wins over distance when it is decisive.
    const decisiveVelocity = Math.abs(info.velocity.y) > FLICK_VELOCITY;
    const passed = Math.abs(info.offset.y) > TRAVEL || decisiveVelocity;
    if (!passed) { snapBack(); return; }

    const intent = decisiveVelocity ? info.velocity.y : info.offset.y;

    if (intent < 0) {
      if (isEndCard) { snapBack(); return; }
      void commitSwipe(1);
      return;
    }

    // Downwards is first a back gesture: an open sheet closes before the deck moves.
    if (isInfoOpen) { setIsInfoOpen(false); snapBack(); return; }
    if (currentIndex === 0) { snapBack(); return; }
    void commitSwipe(-1);
  };

  // The rect is measured once per hover, not on every pointer move: reading
  // layout inside a move handler was the forced-reflow cost.
  const handlePointerEnter = () => {
    if (prefersReducedMotion) return;
    cardRectRef.current = cardRef.current?.getBoundingClientRect() ?? null;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (prefersReducedMotion || isDraggingRef.current) return;
    const rect = cardRectRef.current;
    if (!rect) return;
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    tiltRawX.set((0.5 - y) * 20);
    tiltRawY.set((x - 0.5) * 20);
  };

  const handlePointerLeave = () => {
    cardRectRef.current = null;
    tiltRawX.set(0);
    tiltRawY.set(0);
  };

  // Warm the next cover so advancing does not show an empty frame.
  // Preload by URL, not by array identity: a synopsis translation replaces the
  // card object, and depending on `recommendations` would re-run this needlessly.
  // Both deck sources can carry a cover: AniList always, a Serie once TVmaze
  // has hydrated it.
  const nextCoverImage = useMemo(() => recommendations[currentIndex + 1]?.coverImage, [recommendations, currentIndex]);

  useEffect(() => {
    if (!nextCoverImage) return;
    const preload = new Image();
    preload.src = nextCoverImage;
  }, [nextCoverImage]);

  /**
   * Primary sheet action. AniList cards and TVmaze-hydrated Serie cards are
   * added straight to the library and advance; any other AI card keeps its
   * existing search hand-off untouched.
   */
  const handleSelect = async () => {
    if (!currentCard) return;

    const isAddable =
      currentCard.kind === 'anilist' ||
      (currentCard.kind === 'ai' && typeof currentCard.tvmazeId === 'number');

    if (!isAddable) {
      onSelectRecommendation(currentCard.title, currentCard.mediaType);
      setIsInfoOpen(false);
      return;
    }

    if (isAdding) return;
    setIsAdding(true);
    try {
      if (currentCard.kind === 'anilist') {
        await onAddAniList?.(currentCard);
      } else {
        await onAddSerie?.(currentCard);
      }
      setIsInfoOpen(false);
      handleNext();
    } finally {
      setIsAdding(false);
    }
  };

  // Background style
  const bgStyle = useMemo(() => {
    if (isLoading || recommendations.length === 0) return { background: '#09090B' };
    if (isEndCard) return { background: '#09090B' };
    if (!currentCard) return { background: '#09090B' };

    const colors = getColorData(currentCard.title);
    return {
      background: `radial-gradient(circle at 50% 30%, ${colors.shadow}40 0%, #09090B 100%)`
    };
  }, [currentCard, isEndCard, isLoading, recommendations.length]);

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col items-center justify-center overflow-hidden touch-none"
      style={bgStyle}
    >
      <div className="absolute inset-0 bg-[#09090B]/20 backdrop-blur-[2px]"></div>

      {/* CARD CONTAINER */}
      <div className="relative w-full max-w-md h-[70vh] md:h-[600px] perspective-1000 flex items-center justify-center z-50">

        {/* LOADING STATE */}
        {isLoading && <LoadingCard />}

        {/* EMPTY/ERROR STATE (Challenge Card) */}
        {!isLoading && recommendations.length === 0 && <NoResultsCard onGoBack={onGoBack} />}

        {/* RESULTS STATE */}
        {!isLoading && recommendations.length > 0 && (
          <>
          {/* ACTIVE CARD — Double-Bezel at Large Scale */}
          <motion.div
            ref={cardRef}
            className="relative w-[90%] md:w-[360px] h-full rounded-[2rem] bg-[#111113] p-1.5 ring-1 ring-white/[0.06] transform-style-3d cursor-pointer"
            style={{
              y: dragY,
              rotate: cardRotate,
              opacity: cardOpacity,
              rotateX: tiltX,
              rotateY: tiltY,
              transformPerspective: 1000,
              willChange: 'transform',
              boxShadow: isEndCard ? 'none' : `0 8px 48px ${cardColors.shadow}33`,
            }}
            // Free 1:1 follow with no constraints: a rubber band that moves at a
            // fraction of the finger reads as lag, not as physics.
            drag={prefersReducedMotion ? false : 'y'}
            dragMomentum={false}
            onPointerDown={(e) => { pointerStartRef.current = { x: e.clientX, y: e.clientY }; }}
            onDragStart={() => { isDraggingRef.current = true; }}
            onDragEnd={handleDragEnd}
            onPointerEnter={handlePointerEnter}
            onPointerMove={handlePointerMove}
            onPointerLeave={handlePointerLeave}
            // A click follows every pointerup, the release of a swipe included.
            // Comparing it against where the gesture started is what keeps the
            // synopsis of the *next* card from opening by itself.
            onClick={(e) => {
              const start = pointerStartRef.current;
              pointerStartRef.current = null;
              if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) return;
              if (!isEndCard) setIsInfoOpen(true);
            }}
          >
            {isEndCard ? (
              <EndCard
                onLoadMore={onLoadMore}
                onGoBack={onGoBack}
                count={recommendations.length}
                loadMoreLabel={isAniListDeck ? 'Ver más' : undefined}
                canLoadMore={isAniListDeck ? !isExhausted : true}
              />
            ) : currentCard ? (
              <div className="absolute inset-0 rounded-[calc(2rem-0.375rem)] overflow-hidden bg-[#18181B]">
                {currentCard.kind === 'anilist' ? (
                  <AniListCard card={currentCard} />
                ) : currentCard.coverImage ? (
                  // A Serie hydrated by TVmaze: same poster presentation as the
                  // AniList deck, but the card stays an AI card (no catalog id).
                  <PosterCard
                    title={currentCard.title}
                    coverImage={currentCard.coverImage}
                    genres={currentCard.genres ?? []}
                  />
                ) : (
                  <GenerativeCard title={currentCard.title} type={currentCard.mediaType} />
                )}
                {currentCard.kind !== 'anilist' && (
                <div className="absolute bottom-6 left-0 right-0 text-center transition-opacity duration-300 pointer-events-none" style={{ opacity: isInfoOpen ? 0 : 1 }}>
                  <p className="text-xs font-extrabold text-white/60 flex items-center justify-center gap-2 bg-[#09090B]/30 backdrop-blur-md py-1 px-3 rounded-full mx-auto w-fit uppercase" style={{ letterSpacing: '0.1em' }}>
                    <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10" /><line x1="12" y1="16" x2="12" y2="12" /><line x1="12" y1="8" x2="12.01" y2="8" /></svg>
                    Toca para detalles
                  </p>
                </div>
                )}
              </div>
            ) : null}
          </motion.div>

            {/* Desktop Navigation Arrows */}
            {!isEndCard && (
          <div
            className="absolute right-[-60px] top-1/2 -translate-y-1/2 hidden md:flex items-center justify-center cursor-pointer hover:scale-110 transition-transform p-2 active:scale-[0.97]"
            style={{ transitionTimingFunction: 'cubic-bezier(0.32, 0.72, 0, 1)' }}
            onClick={(e) => { e.stopPropagation(); handleNext(); }}
          >
            <div className="bg-[#111113]/80 backdrop-blur-xl p-3 rounded-full ring-1 ring-white/[0.12]">
              <ChevronDown className="w-6 h-6 text-white" />
            </div>
          </div>
        )}
        {currentIndex > 0 && (
          <div
            className="absolute left-[-60px] top-1/2 -translate-y-1/2 hidden md:flex items-center justify-center cursor-pointer hover:scale-110 transition-transform p-2 active:scale-[0.97]"
            style={{ transitionTimingFunction: 'cubic-bezier(0.32, 0.72, 0, 1)' }}
            onClick={(e) => { e.stopPropagation(); handlePrev(); }}
          >
            <div className="bg-[#111113]/80 backdrop-blur-xl p-3 rounded-full ring-1 ring-white/[0.12]">
              <ChevronUp className="w-6 h-6 text-white" />
            </div>
          </div>
            )}
          </>
        )}
      </div>

      {/* ESCAPE HATCH — a generation can take close to a minute, and the nav bar
          is hidden while loading, which would trap the user on a full-screen
          deck with no way back. */}
      {isLoading && (
        <div className="absolute top-4 left-0 right-0 z-50 px-4 md:px-6 pt-safe flex justify-end w-full max-w-lg mx-auto pointer-events-none">
          <button
            onClick={onGoBack}
            aria-label="Salir de la generación"
            className="pointer-events-auto bg-[#111113]/80 hover:bg-[#1C1C1F]/80 backdrop-blur-xl text-white px-4 py-2 rounded-full text-xs font-bold transition-all ring-1 ring-white/[0.08] flex items-center gap-2 shadow-lg hover:scale-105 active:scale-[0.97]"
            style={{ transitionTimingFunction: 'cubic-bezier(0.32, 0.72, 0, 1)' }}
          >
            <ArrowLeft className="w-3 h-3" />
            <span>Salir</span>
          </button>
        </div>
      )}

      {/* NAVIGATION BAR */}
      {!isLoading && recommendations.length > 0 && (
        <div className="absolute top-4 left-0 right-0 z-50 px-4 md:px-6 pt-safe flex justify-between items-center w-full max-w-lg mx-auto pointer-events-none">
          {!isEndCard ? (
          <div className="pointer-events-auto bg-[#111113]/80 backdrop-blur-xl ring-1 ring-white/[0.08] rounded-full px-4 py-2 flex items-center gap-2 shadow-lg animate-fade-in-up">
            <Sparkles className="w-3 h-3 text-yellow-400" />
            <span className="text-xs font-bold text-white font-mono" style={{ letterSpacing: '0.02em' }}>
              {currentIndex + 1} / {recommendations.length}
            </span>
          </div>
        ) : <div></div>}

        <button
          onClick={onGoBack}
          aria-label="Volver a filtros"
          className="pointer-events-auto bg-[#111113]/80 hover:bg-[#1C1C1F]/80 backdrop-blur-xl text-white px-4 py-2 rounded-full text-xs font-bold transition-all ring-1 ring-white/[0.08] flex items-center gap-2 shadow-lg animate-fade-in-up hover:scale-105 active:scale-[0.97]"
          style={{ transitionTimingFunction: 'cubic-bezier(0.32, 0.72, 0, 1)' }}
        >
            <ArrowLeft className="w-3 h-3" />
            <span>Filtros</span>
          </button>
        </div>
      )}

      {/* INFO SHEET */}
      {!isLoading && !isEndCard && currentCard && (
        <InfoSheet
          card={currentCard}
          selectedMood={selectedMood}
          eyebrow={isAniListCard ? 'Recomendación de AniList' : 'Recomendación IA'}
          meta={isAniListCard ? formatCardMeta(currentCard) : currentCard.status}
          actionLabel={canAddDirectly ? 'Agregar' : 'Buscar obra'}
          actionVariant={canAddDirectly ? 'add' : 'search'}
          isBusy={canAddDirectly && isAdding}
          isOpen={isInfoOpen}
          onClose={() => setIsInfoOpen(false)}
          onSelect={handleSelect}
          onNext={handleNext}
        />
      )}

      {/* Mobile Swipe Trigger Zone (Invisible Overlay) */}
      <div
        className="absolute inset-0 z-40 md:hidden"
        style={{ touchAction: 'none' }}
        onClick={() => !isLoading && recommendations.length > 0 && !isEndCard && !isInfoOpen && setIsInfoOpen(true)}
      />
      <style>{`
        .perspective-1000 { perspective: 1000px; }
        .transform-style-3d { transform-style: preserve-3d; }
.pt-safe { padding-top: env(safe-area-inset-top, 20px); }
        `}</style>
      </div>
    );
};

export const ImmersiveView = React.memo(ImmersiveViewInner);
