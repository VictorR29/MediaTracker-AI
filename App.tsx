import React, { useState, useEffect, useRef, useCallback } from 'react';
import { BrowserRouter, useNavigate, useLocation } from 'react-router-dom';
import { useShallow } from 'zustand/react/shallow';
import {
  LayoutGrid, Bookmark, PlusCircle, Compass, BarChart2,
  Search as SearchIcon, LogOut, Settings, User, ArrowUp, MoreVertical
} from 'lucide-react';
import { useToast } from './context/ToastContext';
import { MediaItem, parseAccentToRgb } from './types';
import type { AiDeckCard, AniListDeckCard } from './components/discovery/types';
import { buildDiscoveryItem, buildSerieItem } from './components/discovery/deck';
import { searchMediaInfo } from './services/geminiService';
import { fetchTvmazeShow, hydrateSerieFromTvmaze } from './services/tvmazeService';

import { useAuthStore } from './stores/useAuthStore';
import { useLibraryStore } from './stores/useLibraryStore';
import { useUIStore } from './stores/useUIStore';
import { incrementProgress, toggleFavorite } from './stores/useActions';
import { useDeleteConfirm } from './hooks/useDeleteConfirm';
import { useDataHandlers } from './hooks/useDataHandlers';
import { useAiringAutoRefresh } from './hooks/useAiringAutoRefresh';

import { AppRouter } from './components/AppRouter';
import { SettingsModal } from './components/SettingsModal';
import { LoadingOverlay } from './components/LoadingOverlay';
import { ErrorBoundary } from './components/ErrorBoundary';
import { MobileMenuSheet } from './components/MobileMenuSheet';

// ─── Inner App (needs router context) ───────────────────────────────

const AppInner: React.FC = () => {
  const { showToast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();

  // Stores
  const { userProfile, isAuthenticated, init: initAuth } = useAuthStore(
    useShallow(s => ({ userProfile: s.userProfile, isAuthenticated: s.isAuthenticated, init: s.init }))
  );
  const { library, loadLibrary, updateItem, addItem, isRestoring } = useLibraryStore(
    useShallow(s => ({
      library: s.library,
      loadLibrary: s.loadLibrary,
      updateItem: s.updateItem,
      addItem: s.addItem,
      isRestoring: s.isRestoring,
    }))
  );

  // Refresh airing data once per session, after the library is available and
  // batched by id: never one request per work.
  useAiringAutoRefresh(!isRestoring && library.length > 0);

const {
  isImmersiveMode, isBottomNavVisible, showScrollTop,
  isSettingsOpen, setSettingsOpen, setImmersiveMode,
  setBottomNavVisible, setShowScrollTop, setLibraryScrollY, setLastOpenedItemId,
  setMobileMenuOpen, lastActiveColor, setLastActiveColor
} = useUIStore(useShallow(s => ({
  isImmersiveMode: s.isImmersiveMode,
  isBottomNavVisible: s.isBottomNavVisible,
  showScrollTop: s.showScrollTop,
  isSettingsOpen: s.isSettingsOpen,
  setSettingsOpen: s.setSettingsOpen,
  setImmersiveMode: s.setImmersiveMode,
  setBottomNavVisible: s.setBottomNavVisible,
  setShowScrollTop: s.setShowScrollTop,
  setLibraryScrollY: s.setLibraryScrollY,
  setLastOpenedItemId: s.setLastOpenedItemId,
  setMobileMenuOpen: s.setMobileMenuOpen,
  lastActiveColor: s.lastActiveColor,
  setLastActiveColor: s.setLastActiveColor,
})));
  const lastScrollYRef = useRef(0);

  // Custom hooks
  const { DeleteModal, requestDelete, pendingDeleteId } = useDeleteConfirm(() => {
    if (location.pathname.startsWith('/item/')) navigate('/');
  });
  const dataHandlers = useDataHandlers();

  // Local state (search-only, doesn't belong in a store)
  const [isSearching, setIsSearching] = useState(false);
  const [isHeaderVisible, setIsHeaderVisible] = useState(true);

  // Init auth + library on mount
  useEffect(() => {
    initAuth()
      .then(() => loadLibrary())
      .then(() => {
        const { loadError } = useLibraryStore.getState();
        if (loadError) showToast(loadError, 'error');
      })
      .catch((err) => {
        // Auth init already handles its own failure; this is the last guard so
        // a rejected promise never stays unhandled.
        console.error('Application bootstrap failed', err);
      });
  }, []);

  // Scroll handling for bottom nav + scroll-top + header visibility (ref-based to avoid re-render per pixel)
  useEffect(() => {
    let frame = 0;
    const handleScroll = () => {
      // Coalesce bursts of scroll events into one read per frame.
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const currentScrollY = window.scrollY;
        const previousScrollY = lastScrollYRef.current;
        const ui = useUIStore.getState();

        const nextBottomNavVisible = !(currentScrollY > previousScrollY && currentScrollY > 100);
        if (nextBottomNavVisible !== ui.isBottomNavVisible) {
          setBottomNavVisible(nextBottomNavVisible);
        }

        const nextShowScrollTop = currentScrollY > 300;
        if (nextShowScrollTop !== ui.showScrollTop) {
          setShowScrollTop(nextShowScrollTop);
        }

        // Header: hide on scroll down, show on scroll up (after 100px threshold).
        // Functional update bails out when the value does not flip.
        const nextHeaderVisible = currentScrollY > 100 ? currentScrollY < previousScrollY : true;
        setIsHeaderVisible(prev => (prev === nextHeaderVisible ? prev : nextHeaderVisible));

        lastScrollYRef.current = currentScrollY;
      });
    };
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', handleScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  // ─── Navigation helpers ─────────────────────────────────────────

const handleOpenDetail = useCallback((item: MediaItem) => {
  setLibraryScrollY(window.scrollY);
  setLastOpenedItemId(item.id);
  // Update last active color for bottom nav tint
  if (item.aiData?.primaryColor) {
    setLastActiveColor(item.aiData.primaryColor);
  }
  navigate(`/item/${item.id}`);
  window.scrollTo({ top: 0, behavior: 'instant' });
}, [navigate, setLibraryScrollY, setLastOpenedItemId, setLastActiveColor]);

  const handleNavClick = (targetPath: string) => {
    if (targetPath === '/') {
      // LibraryView will restore its saved scroll position on mount
    } else {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
    navigate(targetPath);
  };

  // ─── CRUD / Actions ────────────────────────────────────────────

  const handleUpdateItem = async (updated: MediaItem) => {
    // The store owns persistence (addItem/updateItem write to IndexedDB), so this
    // must await them: MediaCard reports "Cambios guardados" only after the write.
    const exists = library.find(i => i.id === updated.id);
    if (!exists) await addItem(updated); else await updateItem(updated);
  };

  const handleIncrementProgress = useCallback((item: MediaItem) => {
    return incrementProgress(item, showToast, showToast);
  }, [showToast]);

  const handleToggleFavorite = useCallback((item: MediaItem) => {
    return toggleFavorite(item);
  }, []);

  const handleRecommendationSelect = async (title: string, type: string) => {
    navigate('/add');
    if (!userProfile?.apiKey) return;
    setIsSearching(true);
    try {
      const data = await searchMediaInfo(title, userProfile.apiKey, type);
      if (!data) {
        showToast(`Sin resultados para "${title}". Probá con el título original o agregalo manualmente.`, "error");
      }

      // Gemini leaves Series without a poster and with invented episode counts.
      // TVmaze fills those facts only; the recommendation is already decided.
      // The hydration lives in `hydrateSerieFromTvmaze` because the direct
      // search in `SearchView` needs exactly the same pass. `SearchView` stores
      // `state.searchData` as `aiData`, so hydrating here is what carries the
      // real cover into the library.
      let hydrated = data;
      if (hydrated && type === 'Serie') {
        hydrated = (await hydrateSerieFromTvmaze(hydrated)).aiData;
      }

      navigate('/add', { state: { searchQuery: title, searchType: type, searchData: hydrated } });
    } catch (e) {
      showToast("Error buscando recomendación", "error");
    } finally {
      setIsSearching(false);
    }
  };

  /**
   * AniList deck → library in one tap. The item is created already linked to its
   * AniList id, and the user stays on the deck instead of navigating away.
   */
  const handleAddDiscoveryItem = async (card: AniListDeckCard) => {
    const newItem = buildDiscoveryItem(card);

    await addItem(newItem);
    showToast('Agregada a tu biblioteca', 'success');
  };

  /**
   * TVmaze-hydrated Serie deck → library in one tap. The detail request only
   * enriches the item: a failure still adds it from the card's own data, and the
   * user stays on the deck exactly like the AniList path.
   */
  const handleAddSerieCard = async (card: AiDeckCard) => {
    if (typeof card.tvmazeId !== 'number') return;

    const detail = await fetchTvmazeShow(card.tvmazeId).catch(() => null);

    await addItem(buildSerieItem(card, detail));
    showToast('Agregada a tu biblioteca', 'success');
  };

  const scrollToTop = () => window.scrollTo({ top: 0, behavior: 'smooth' });
  const currentPath = location.pathname;

  // Convert accent / last-active color to rgb for inline styles
  const baseAccentRgb = parseAccentToRgb(userProfile?.accentColor);
  const activeColorRgb = lastActiveColor ? lastActiveColor.replace('#', '').match(/.{2}/g)?.map(c => parseInt(c, 16)).join(',') : baseAccentRgb;
  const activeColorHex = lastActiveColor || parseAccentToRgb(userProfile?.accentColor);

  // Check if we're on a detail view for dynamic tint
  const isDetailView = currentPath.startsWith('/item/');
  const detailItem = isDetailView ? library.find(i => i.id === currentPath.split('/')[2]) : null;
  const detailColor = detailItem?.aiData?.primaryColor;
  const detailRgb = detailColor ? detailColor.replace('#', '').match(/.{2}/g)?.map(c => parseInt(c, 16)).join(',') : undefined;

  // Desktop Nav Link
  const DesktopNavLink = ({ icon: Icon, label, active, onClick }: { icon: any, label: string, active: boolean, onClick: () => void }) => (
    <button onClick={onClick}
      className={`flex items-center gap-2 px-4 py-2 rounded-full text-sm font-bold ${active ? 'bg-white/[0.08] text-white' : 'text-zinc-400 hover:text-white hover:bg-white/[0.04]'}`}>
      <Icon className={`w-4 h-4 ${active ? 'text-white' : ''}`} />{label}
    </button>
  );

  // Not authenticated → full-screen lock, no app chrome
  if (!isAuthenticated) {
    return (
      <div className="min-h-[100dvh] bg-zinc-950">
        <AppRouter
          onOpenDetail={handleOpenDetail}
          onIncrementProgress={handleIncrementProgress}
          onToggleFavorite={handleToggleFavorite}
          onRequestDelete={requestDelete}
          pendingDeleteId={pendingDeleteId}
          onUpdateItem={handleUpdateItem}
          onRecommendationSelect={handleRecommendationSelect}
          onAddDiscoveryItem={handleAddDiscoveryItem}
          onAddSerieCard={handleAddSerieCard}
          onImportBackup={dataHandlers.handleImportBackup}
          isRestoring={isRestoring}
          onToggleImmersive={setImmersiveMode}
          onSearchingChange={setIsSearching}
        />
      </div>
    );
  }

  return (
    <div className="min-h-[100dvh] bg-zinc-950 text-zinc-200 font-sans selection:bg-violet-500/30">
      <LoadingOverlay isVisible={isRestoring} type="restore" />
      <LoadingOverlay isVisible={isSearching} type="search" />

      {/* Header — Floating Glass Pill (auto-hide on scroll down, fixed position) */}
      {!isImmersiveMode && (
        <div className="fixed top-0 left-0 right-0 z-40 flex justify-center px-4 md:px-6 pt-3 pointer-events-none">
          <header
            className={`w-auto max-w-5xl rounded-full px-5 py-2.5 flex items-center justify-between gap-6 relative transition-all duration-300 ease-spring pointer-events-auto ${isHeaderVisible ? 'translate-y-0 opacity-100' : '-translate-y-[120%] opacity-0'}`}
            style={{
              background: `linear-gradient(135deg, rgba(24,24,27,0.75) 0%, rgba(9,9,11,0.82) 100%)`,
              backdropFilter: 'blur(40px) saturate(1.8)',
              WebkitBackdropFilter: 'blur(40px) saturate(1.8)',
              boxShadow: detailRgb
                ? `0 4px 24px rgba(0,0,0,0.35), inset 0 -1px 0 rgba(${detailRgb}, 0.18), 0 0 0 1px rgba(255,255,255,0.06)`
                : `0 4px 24px rgba(0,0,0,0.35), inset 0 -1px 0 rgba(${activeColorRgb}, 0.12), 0 0 0 1px rgba(255,255,255,0.06)`,
            }}
          >
          {/* LEFT: Avatar + username */}
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 md:w-10 md:h-10 flex-shrink-0 rounded-full p-0.5" style={{ background: `linear-gradient(135deg, rgb(${activeColorRgb}), rgb(${baseAccentRgb}))`, boxShadow: `0 0 16px rgba(${activeColorRgb},0.40)` }}>
              <div className="w-full h-full rounded-full bg-zinc-900 overflow-hidden">
                {userProfile?.avatarUrl ? <img src={userProfile.avatarUrl} alt="Profile" className="w-full h-full object-cover" />
                : <div className="w-full h-full flex items-center justify-center"><User className="w-5 h-5" /></div>}
              </div>
            </div>
            <h1 className="font-bold text-white text-sm md:text-base truncate min-w-0">{userProfile?.username}</h1>
          </div>

          {/* CENTER (desktop only): Nav pills */}
          <nav className="hidden md:flex items-center gap-1 flex-1 justify-center">
            <DesktopNavLink icon={LayoutGrid} label="Biblioteca" active={currentPath === '/' || currentPath.startsWith('/item/')} onClick={() => handleNavClick('/')} />
            <DesktopNavLink icon={Bookmark} label="Deseos" active={currentPath === '/wishlist'} onClick={() => handleNavClick('/wishlist')} />
            <DesktopNavLink icon={PlusCircle} label="Añadir" active={currentPath === '/add'} onClick={() => handleNavClick('/add')} />
            <DesktopNavLink icon={Compass} label="Descubrir" active={currentPath === '/discover'} onClick={() => handleNavClick('/discover')} />
            <DesktopNavLink icon={BarChart2} label="Stats" active={currentPath === '/stats'} onClick={() => handleNavClick('/stats')} />
          </nav>

          {/* RIGHT: Settings + Logout (desktop) / More (mobile) */}
          <div className="flex items-center gap-1 md:gap-2 flex-shrink-0">
            <button
              onClick={() => setSettingsOpen(true)}
              aria-label="Configuración"
              className="hidden md:flex p-2 text-zinc-400 hover:text-white hover:bg-white/[0.06] rounded-full transition-colors"
            >
              <Settings className="w-5 h-5" />
            </button>
            <button
              onClick={() => useAuthStore.getState().logout()}
              aria-label="Cerrar sesión"
              className="hidden md:flex p-2 text-zinc-400 hover:text-red-400 hover:bg-white/[0.06] rounded-full transition-colors"
            >
              <LogOut className="w-5 h-5" />
            </button>
            {/* Mobile: single "more" button that opens the menu sheet */}
            <button
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Abrir menú"
              className="md:hidden p-2 text-zinc-400 hover:text-white hover:bg-white/[0.06] rounded-full transition-colors"
              title="Menú"
            >
              <MoreVertical className="w-5 h-5" />
            </button>
          </div>
        </header>
        </div>
      )}

      {/* Main */}
      <main className={`pt-20 pb-24 px-4 md:px-8 md:pt-4 max-w-7xl mx-auto min-h-[100dvh] ${isImmersiveMode ? 'pt-0 px-0 max-w-none' : ''}`}>
        <AppRouter
          onOpenDetail={handleOpenDetail}
          onIncrementProgress={handleIncrementProgress}
          onToggleFavorite={handleToggleFavorite}
          onRequestDelete={requestDelete}
          pendingDeleteId={pendingDeleteId}
          onUpdateItem={handleUpdateItem}
          onRecommendationSelect={handleRecommendationSelect}
          onAddDiscoveryItem={handleAddDiscoveryItem}
          onAddSerieCard={handleAddSerieCard}
          onImportBackup={dataHandlers.handleImportBackup}
          isRestoring={isRestoring}
          onToggleImmersive={setImmersiveMode}
          onSearchingChange={setIsSearching}
        />
      </main>

      <DeleteModal />
      <MobileMenuSheet />

      {/* Scroll To Top */}
      <button onClick={scrollToTop}
	className={`fixed right-4 md:right-8 z-40 bg-white text-zinc-900 p-3 rounded-full shadow-lg shadow-white/[0.15] ring-1 ring-white/[0.10] transition-transform duration-200 transform hover:scale-110 active:scale-95 flex items-center justify-center ${showScrollTop ? 'translate-y-0 opacity-100' : 'translate-y-20 opacity-0 pointer-events-none'} ${isBottomNavVisible && !isImmersiveMode ? 'bottom-20 md:bottom-8' : 'bottom-4 md:bottom-8'}`}
        aria-label="Volver arriba">
        <ArrowUp className="w-6 h-6" />
      </button>

      {/* Mobile Bottom Nav — Frosted Glass + Dynamic Tint */}
      <nav
        className={`md:hidden fixed bottom-0 w-full pb-[env(safe-area-inset-bottom,0px)] pt-2 px-1 flex justify-around items-center z-40 transition-transform duration-200 ${isImmersiveMode || !isBottomNavVisible ? 'translate-y-full' : 'translate-y-0'}`}
        style={{
          background: `linear-gradient(to top, rgba(9,9,11,0.92) 0%, rgba(24,24,27,0.78) 100%)`,
          backdropFilter: 'blur(40px) saturate(1.8)',
          WebkitBackdropFilter: 'blur(40px) saturate(1.8)',
          borderTop: `1px solid rgba(${activeColorRgb},0.12)`,
          boxShadow: `0 -4px 24px rgba(0,0,0,0.40), inset 0 1px 0 rgba(255,255,255,0.04)`,
        }}
      >
        {/* Biblioteca */}
        <button onClick={() => handleNavClick('/')} aria-label="Biblioteca" className={`flex flex-col items-center gap-1 p-2 min-w-[60px] ${currentPath === '/' || currentPath.startsWith('/item/') ? 'text-white' : 'text-zinc-500'} transition-colors duration-300 ease-spring`}>
          <LayoutGrid
            className="w-5 h-5"
            style={currentPath === '/' || currentPath.startsWith('/item/')
              ? { filter: `drop-shadow(0 0 6px rgba(${activeColorRgb},0.50))` }
              : undefined}
          />
          <span className="text-[11px] font-bold">Biblio</span>
        </button>

        {/* Deseos */}
        <button onClick={() => handleNavClick('/wishlist')} aria-label="Deseos" className={`flex flex-col items-center gap-1 p-2 min-w-[60px] ${currentPath === '/wishlist' ? 'text-white' : 'text-zinc-500'} transition-colors duration-300 ease-spring`}>
          <Bookmark
            className="w-5 h-5"
            style={currentPath === '/wishlist'
              ? { filter: `drop-shadow(0 0 6px rgba(${activeColorRgb},0.50))` }
              : undefined}
          />
          <span className="text-[11px] font-bold">Deseos</span>
        </button>

        {/* Añadir (+) */}
        <button onClick={() => handleNavClick('/add')} aria-label="Añadir obra" className="flex flex-col items-center gap-1 p-2 min-w-[60px]">
          <div
            className={`bg-white text-zinc-900 p-3 rounded-full -mt-8 ring-4 ring-[#09090B] transition-transform active:scale-95 ${currentPath === '/add' ? 'ring-white/50' : ''}`}
            style={{
              boxShadow: `0 0 20px rgba(${activeColorRgb},0.35), 0 0 40px rgba(${activeColorRgb},0.15), 0 8px 24px rgba(0,0,0,0.50)`
            }}>
            <PlusCircle className="w-6 h-6" />
          </div>
          <span className="text-[11px] font-bold opacity-0">Nuevo</span>
        </button>

        {/* Descubrir */}
        <button onClick={() => handleNavClick('/discover')} aria-label="Descubrir" className={`flex flex-col items-center gap-1 p-2 min-w-[60px] ${currentPath === '/discover' ? 'text-white' : 'text-zinc-500'} transition-colors duration-300 ease-spring`}>
          <Compass
            className="w-5 h-5"
            style={currentPath === '/discover'
              ? { filter: `drop-shadow(0 0 6px rgba(${activeColorRgb},0.50))` }
              : undefined}
          />
          <span className="text-[11px] font-bold">Descubrir</span>
        </button>

        {/* Stats */}
        <button onClick={() => handleNavClick('/stats')} aria-label="Estadísticas" className={`flex flex-col items-center gap-1 p-2 min-w-[60px] ${currentPath === '/stats' ? 'text-white' : 'text-zinc-500'} transition-colors duration-300 ease-spring`}>
          <BarChart2
            className="w-5 h-5"
            style={currentPath === '/stats'
              ? { filter: `drop-shadow(0 0 6px rgba(${activeColorRgb},0.50))` }
              : undefined}
          />
          <span className="text-[11px] font-bold">Stats</span>
        </button>
      </nav>

      {/* Settings */}
      {userProfile && (
        <SettingsModal
          isOpen={isSettingsOpen}
          onClose={() => setSettingsOpen(false)}
          userProfile={userProfile}
          onUpdateProfile={async (p) => { await useAuthStore.getState().updateProfile(p); }}
          onImportBackup={dataHandlers.handleImportBackup}
          onExportBackup={dataHandlers.handleExportBackup}
          onImportCatalog={dataHandlers.handleImportCatalog}
          onExportCatalog={dataHandlers.handleExportCatalog}
          onClearLibrary={dataHandlers.handleClearLibrary}
          library={library}
          onLibraryUpdate={(newLib) => useLibraryStore.setState({ library: newLib })}
        />
      )}
    </div>
  );
};

// ─── Root App with providers ───────────────────────────────────────

const App: React.FC = () => (
  <ErrorBoundary>
    <BrowserRouter>
      <AppInner />
    </BrowserRouter>
  </ErrorBoundary>
);

export default App;
