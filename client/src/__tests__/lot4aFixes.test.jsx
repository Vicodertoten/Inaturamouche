import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { extractImageUrlsFromQuestion } from '../utils/imagePreload.js';
import BottomSheet from '../shared/ui/BottomSheet.jsx';

describe('Lot 4A fixes', () => {
  it('extractImageUrlsFromQuestion extracts R2 default_photo URLs from choice_taxa_details', () => {
    const urls = extractImageUrlsFromQuestion({
      image_urls: ['https://media.inaturaquizz.com/media/photos/main.webp'],
      choice_taxa_details: [
        {
          taxon_id: 1,
          default_photo: {
            medium_url: 'https://media.inaturaquizz.com/media/photos/1/medium.webp',
            small_url: 'https://media.inaturaquizz.com/media/photos/1/small.webp',
          },
        },
        {
          taxon_id: 2,
          default_photo: {
            url: 'https://media.inaturaquizz.com/media/photos/2/medium.webp',
          },
        },
      ],
    });

    expect(urls).toContain('https://media.inaturaquizz.com/media/photos/main.webp');
    expect(urls).toContain('https://media.inaturaquizz.com/media/photos/1/medium.webp');
    expect(urls).toContain('https://media.inaturaquizz.com/media/photos/2/medium.webp');
  });

  it('BottomSheet.dismiss fires onClose at most once even if both transitionend and timeout fire', () => {
    vi.useFakeTimers();
    const onClose = vi.fn();

    render(
      <BottomSheet open={true} onClose={onClose} ariaLabel="Test sheet">
        <button type="button">First button</button>
        <button type="button" data-autofocus="true">
          Primary CTA
        </button>
      </BottomSheet>
    );

    const dialog = screen.getByRole('dialog');
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.transitionEnd(dialog);
    vi.advanceTimersByTime(500);

    expect(onClose).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});
