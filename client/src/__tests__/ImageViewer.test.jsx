import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import ImageViewer from '../components/ImageViewer.jsx';

vi.mock('../context/LanguageContext.jsx', () => ({
  useLanguage: () => ({ t: (k) => k }),
}));

describe('ImageViewer', () => {
  it('renders medium image without large srcSet initially, and upgrades to large only on zoom', async () => {
    const images = [
      'https://static.inaturalist.org/photos/12345/medium.jpg',
      'https://static.inaturalist.org/photos/67890/medium.jpg',
    ];
    render(<ImageViewer imageUrls={images} alt="alt text" />);

    const main = await screen.findByAltText('alt text');
    expect(main).toBeInTheDocument();
    expect(main.getAttribute('src')).toContain('/medium.jpg');
    expect(main.getAttribute('srcset')).toBeNull();
    expect(main.getAttribute('fetchpriority')).toBe('high');

    // Click image wrapper to zoom -> upgrades to large
    fireEvent.click(main);
    expect(main.getAttribute('src')).toContain('/large.jpg');

    // Click again resets zoom back to medium
    fireEvent.click(main);
    expect(main.getAttribute('src')).toContain('/medium.jpg');

    // Navigation buttons present and functional
    const prev = screen.getByLabelText('imageViewer.previous');
    const next = screen.getByLabelText('imageViewer.next');
    expect(prev).toBeInTheDocument();
    expect(next).toBeInTheDocument();

    fireEvent.click(next);
    expect(screen.getByAltText('alt text').getAttribute('src')).toContain('67890/medium.jpg');
  });
});
