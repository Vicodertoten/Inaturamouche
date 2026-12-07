import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, renderHook, waitFor } from '@testing-library/react';
import ImageViewer from '../components/ImageViewer.jsx';
import { getSizedImageUrl, isR2MediaUrl } from '../utils/imageUtils.js';
import { usePackPreviews } from '../hooks/usePackPreviews.js';

vi.mock('../context/LanguageContext.jsx', () => ({
  useLanguage: () => ({
    language: 'fr',
    t: (key, _vars, fallback) => fallback || key,
  }),
}));

describe('Phase 2 R2 CDN media & proxy regressions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rewrites media.inaturaquizz.com WebP variants cleanly in getSizedImageUrl', () => {
    const r2Medium = 'https://media.inaturaquizz.com/media/photos/12345/medium.webp';
    expect(isR2MediaUrl(r2Medium)).toBe(true);
    expect(isR2MediaUrl('https://static.inaturalist.org/photos/12345/medium.jpg')).toBe(false);

    expect(getSizedImageUrl(r2Medium, 'square')).toBe(r2Medium);
    expect(getSizedImageUrl(r2Medium, 'small')).toBe(r2Medium);
    expect(getSizedImageUrl(r2Medium, 'medium')).toBe(r2Medium);
    expect(getSizedImageUrl(r2Medium, 'large')).toBe(
      'https://media.inaturaquizz.com/media/photos/12345/large.webp'
    );
    expect(getSizedImageUrl(r2Medium, 'original')).toBe(
      'https://media.inaturaquizz.com/media/photos/12345/large.webp'
    );
  });

  it('sets crossOrigin="anonymous" on ImageViewer only for R2 CDN images', () => {
    const { container, rerender } = render(
      <ImageViewer
        imageUrls={['https://media.inaturaquizz.com/media/photos/42/medium.webp']}
        alt="Great Tit"
      />
    );

    const mainImgR2 = container.querySelector('.image-main');
    expect(mainImgR2?.getAttribute('crossorigin')).toBe('anonymous');

    rerender(
      <ImageViewer
        imageUrls={['https://static.inaturalist.org/photos/42/medium.jpg']}
        alt="Great Tit"
      />
    );

    const mainImgInat = container.querySelector('.image-main');
    expect(mainImgInat?.getAttribute('crossorigin')).toBeNull();
  });

  it('routes loadSavedPackPreview through backend /api/taxa and never calls api.inaturalist.org', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => [
        {
          id: 13094,
          name: 'Parus major',
          default_photo: {
            medium_url: 'https://media.inaturaquizz.com/media/photos/999/medium.webp',
            attribution: '(c) Test',
          },
        },
      ],
    });

    const { result } = renderHook(() => usePackPreviews());
    result.current.loadSavedPackPreview('saved-1', [13094, 144351]);

    await waitFor(() => {
      expect(result.current.getPhotos('saved-1')).toHaveLength(1);
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const calledUrl = String(fetchMock.mock.calls[0][0]);
    expect(calledUrl).toContain('/api/taxa?ids=13094%2C144351');
    expect(calledUrl).not.toContain('api.inaturalist.org');
  });
});
