import { describe, it, expect } from 'vitest';
import React from 'react';
import { render, act, fireEvent } from '@testing-library/react';
import { ImmersiveView } from '../ImmersiveView';
import { ErrorBoundary } from '../../ErrorBoundary';
import type { DeckCard } from '../types';

// jsdom ships no matchMedia and framer's useReducedMotion reads it.
if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList;
}

const card = (id: number): DeckCard => ({
  kind: 'anilist',
  anilistId: id,
  title: `Anime ${id}`,
  mediaType: 'Anime',
  synopsis: 'A synopsis.',
  reason: 'Because',
  genres: ['Action'],
});

const Host: React.FC<{ cards: DeckCard[] }> = ({ cards }) => {
  const [index, setIndex] = React.useState(0);
  return (
    <ImmersiveView
      recommendations={cards}
      currentIndex={index}
      onSetCurrentIndex={setIndex}
      isLoading={false}
      selectedMood={null}
      onSelectRecommendation={() => {}}
      isExhausted={false}
      onLoadMore={() => {}}
      onGoBack={() => {}}
    />
  );
};

/** The deck exits through `commitSwipe`, and so does the desktop arrow. */
const clickNext = async (): Promise<void> => {
  const arrow = document
    .querySelector('svg.lucide-chevron-down')
    ?.closest('div[class*="cursor-pointer"]') as HTMLElement | null;
  await act(async () => {
    arrow?.click();
    // Waits out the 320ms exit tween before the index commits.
    await new Promise(resolve => setTimeout(resolve, 600));
  });
};

const counter = (): string | undefined => document.body.textContent?.match(/\d+ \/ \d+/)?.[0];

/** The active card is the only node carrying `transform-style-3d`. */
const cardEl = (): HTMLElement => document.querySelector('[class*="transform-style-3d"]') as HTMLElement;

/** `InfoSheet` is always mounted; open state is the translate class. */
const sheetIsOpen = (): boolean =>
  !!document.querySelector('[class*="rounded-t-[2rem]"]')?.className.includes('translate-y-0');

describe('ImmersiveView deck navigation', () => {
  it('advances exactly one card per step instead of leaving the range', async () => {
    const cards = [card(1), card(2), card(3)];
    render(
      <ErrorBoundary>
        <Host cards={cards} />
      </ErrorBoundary>,
    );

    expect(counter()).toBe('1 / 3');

    // Regression: the index step and the exit direction used to share one signed
    // number, so advancing subtracted one and `recommendations[-1]` crashed the
    // whole app with "Cannot read properties of undefined (reading 'kind')".
    await clickNext();
    expect(counter()).toBe('2 / 3');

    await clickNext();
    expect(counter()).toBe('3 / 3');

    expect(document.body.textContent).not.toContain('Algo salió mal');
  });

  it('reaches the end card after the last recommendation', async () => {
    const cards = [card(1), card(2)];
    render(
      <ErrorBoundary>
        <Host cards={cards} />
      </ErrorBoundary>,
    );

    await clickNext();
    await clickNext();

    // No positional counter on the end card, and no crash screen either.
    expect(counter()).toBeUndefined();
    expect(document.body.textContent).not.toContain('Algo salió mal');
  });

  it('opens the synopsis on a tap', async () => {
    render(
      <ErrorBoundary>
        <Host cards={[card(1), card(2)]} />
      </ErrorBoundary>,
    );

    expect(sheetIsOpen()).toBe(false);

    await act(async () => {
      fireEvent.pointerDown(cardEl(), { clientX: 100, clientY: 300 });
      fireEvent.click(cardEl(), { clientX: 100, clientY: 301 });
    });

    expect(sheetIsOpen()).toBe(true);
  });

  it('ignores the click a swipe emits in place of a tap', async () => {
    render(
      <ErrorBoundary>
        <Host cards={[card(1), card(2)]} />
      </ErrorBoundary>,
    );

    // A swipe drags the card far from where the gesture started, and the browser
    // still emits a click afterwards. That click used to open the synopsis of the
    // card the swipe had just revealed.
    await act(async () => {
      fireEvent.pointerDown(cardEl(), { clientX: 100, clientY: 400 });
      fireEvent.pointerUp(cardEl(), { clientX: 100, clientY: 200 });
      fireEvent.click(cardEl(), { clientX: 100, clientY: 200 });
    });

    expect(sheetIsOpen()).toBe(false);
  });
});
