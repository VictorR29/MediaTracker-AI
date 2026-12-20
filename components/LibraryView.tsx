import React, { useMemo, useEffect, useRef } from 'react';
import { Search as SearchIcon } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { useShallow } from 'zustand/react/shallow';
import { useLibraryStore } from '../stores/useLibraryStore';
import { useUIStore } from '../stores/useUIStore';
import { useAuthStore } from '../stores/useAuthStore';
import { ContextualGreeting } from './ContextualGreeting';
import { LibraryFilters } from './LibraryFilters';
import { CompactMediaCard } from './CompactMediaCard';
import { CatalogView } from './CatalogView';
import { MediaItem } from '../types';

interface LibraryViewProps {
  onOpenDetail: (item: MediaItem) => void;
  onIncrementProgress: (item: MediaItem) => void;
  onToggleFavorite: (item: MediaItem) => void;
  onRequestDelete: (item: MediaItem) => void;
  pendingDeleteId?: string | null;
}

export const LibraryView: React.FC<LibraryViewProps> = ({
  onOpenDetail,
  onIncrementProgress,
  onToggleFavorite,
  onRequestDelete,
  pendingDeleteId,
}) => {
  // Stagger entrance trigger — increments on mount or filter/view change
  const [staggerTrigger, setStaggerTrigger] = React.useState(0);
  const location = useLocation();
  const view = location.pathname === '/wishlist' ? 'upcoming' : 'library';

  const userProfile = useAuthStore(s => s.userProfile);
  const { library, filters, setFilters, getDisplayedLibrary, getAvailableGenres, getAvailableTropes } = useLibraryStore(
    useShallow(s => ({
      library: s.library,
      filters: s.filters,
      setFilters: s.setFilters,
      getDisplayedLibrary: s.getDisplayedLibrary,
      getAvailableGenres: s.getAvailableGenres,
      getAvailableTropes: s.getAvailableTropes,
    }))
  );
  // `libraryScrollY` is deliberately not subscribed: the debounced scroll write
  // would otherwise re-render the whole grid. It is read through getState below.
  const { libraryViewMode, toggleLibraryViewMode, lastOpenedItemId, setLastOpenedItemId } = useUIStore(
    useShallow(s => ({
      libraryViewMode: s.libraryViewMode,
      toggleLibraryViewMode: s.toggleLibraryViewMode,
      lastOpenedItemId: s.lastOpenedItemId,
      setLastOpenedItemId: s.setLastOpenedItemId,
    }))
  );

  // Restore scroll position on mount (returning from detail view)
  // Uses scrollIntoView on the previously opened card to be resilient
  // to contentVisibility: auto layout shifts
  useEffect(() => {
    if (lastOpenedItemId) {
      const itemId = lastOpenedItemId;
      setLastOpenedItemId(null);
      // Capture the saved position before resetting it, since the value is no
      // longer part of this component's subscription.
      const savedScrollY = useUIStore.getState().libraryScrollY;
      useUIStore.getState().setLibraryScrollY(0);
      // Wait for the grid to render, then scroll to the card
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const cardEl = document.getElementById(`card-${itemId}`);
          if (cardEl) {
            cardEl.scrollIntoView({ block: 'center', behavior: 'instant' });
          } else if (savedScrollY > 0) {
            window.scrollTo({ top: savedScrollY, behavior: 'instant' });
          }
        });
      });
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps — intentionally run once on mount

  // Debounced scroll position save
  const scrollSaveTimerRef = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => {
    const handleScroll = () => {
      clearTimeout(scrollSaveTimerRef.current);
      scrollSaveTimerRef.current = setTimeout(() => {
        useUIStore.getState().setLibraryScrollY(window.scrollY);
      }, 300);
    };
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', handleScroll);
      clearTimeout(scrollSaveTimerRef.current);
    };
  }, []);

  const displayedLibrary = useMemo(() => getDisplayedLibrary(view), [library, filters, view, getDisplayedLibrary]);
  const availableGenres = useMemo(() => getAvailableGenres(), [library, getAvailableGenres]);
  const availableTropes = useMemo(() => getAvailableTropes(), [library, getAvailableTropes]);

  // Trigger stagger re-entrance on view/filter change (mount is handled locally by each card).
  // The query text is intentionally excluded: the grid is already re-filtered by the debounced input.
  React.useEffect(() => {
    setStaggerTrigger(t => t + 1);
  }, [view, filters.status, filters.genre, filters.trope, filters.sortBy]);

  return (
    <div>
      <ContextualGreeting userProfile={userProfile!} library={library} view={view} />

      {/* Wishlist has no filters: its list is fixed to planned/returning works.
          Rendering the shared filter bar there would show controls that do
          nothing, so it is only mounted on the library view. */}
      {view === 'library' && (
        <LibraryFilters
          filters={filters}
          onChange={setFilters}
          availableGenres={availableGenres}
          availableTropes={availableTropes}
          viewMode={libraryViewMode}
          onToggleViewMode={toggleLibraryViewMode}
        />
      )}

      {libraryViewMode === 'catalog' && view === 'library' ? (
        <CatalogView
          library={displayedLibrary}
          onOpenDetail={onOpenDetail}
        />
      ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4 md:gap-6">
          {displayedLibrary.map((item, index) => (
            <CompactMediaCard
              key={item.id}
              id={`card-${item.id}`}
              item={item}
              onClick={onOpenDetail}
              onIncrement={onIncrementProgress}
              onToggleFavorite={onToggleFavorite}
              onDelete={onRequestDelete}
              isPendingDelete={item.id === pendingDeleteId}
              staggerIndex={index}
              staggerTrigger={staggerTrigger}
              // Only first 8 cards get mount stagger; rest use IntersectionObserver
              useMountStagger={index < 8}
            />
          ))}
		{displayedLibrary.length === 0 && (
			<div className="col-span-full text-center py-20 text-zinc-500 flex flex-col items-center">
			<div className="w-16 h-16 bg-zinc-800/50 rounded-full flex items-center justify-center mb-4 ring-1 ring-white/[0.06]">
				<SearchIcon className="w-8 h-8 text-zinc-600" />
			</div>
			<p className="text-zinc-400 font-medium">No se encontraron obras</p>
			{view === 'upcoming' && <p className="text-sm mt-1 text-zinc-500">Añade obras a "Planeado" para verlas aquí.</p>}
			</div>
		)}
        </div>
      )}
    </div>
  );
};
