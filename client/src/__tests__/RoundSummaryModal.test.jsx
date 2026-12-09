import React, { act } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import RoundSummaryModal from '../components/RoundSummaryModal.jsx';

const fetchExplanationMock = vi.fn();
const submitExplanationFeedbackMock = vi.fn(async () => ({ ok: true }));
const getTaxonDetailsMock = vi.fn(async () => null);
const trackMetricMock = vi.fn();

vi.mock('../shared/ui', () => ({
  BottomSheet: ({ children }) => <div>{children}</div>,
}));

vi.mock('../context/LanguageContext.jsx', () => ({
  useLanguage: () => ({
    language: 'fr',
    t: (_key, _params, fallback) => fallback || _key,
    getTaxonDisplayNames: (taxon) => ({
      primary: taxon.preferred_common_name || taxon.name,
      secondary: taxon.name,
    }),
  }),
}));

vi.mock('../context/UserContext.jsx', () => ({
  useUser: () => ({
    profile: {
      stats: {
        speciesMastery: {},
        missedSpecies: [],
      },
    },
  }),
}));

vi.mock('../context/GameContext.jsx', () => ({
  useGameData: () => ({
    activePackId: 'belgium_birds',
    gameMode: 'easy',
    mediaType: 'images',
  }),
}));

vi.mock('../services/api', () => ({
  fetchExplanation: (...args) => fetchExplanationMock(...args),
  submitExplanationFeedback: (...args) => submitExplanationFeedbackMock(...args),
  getTaxonDetails: (...args) => getTaxonDetailsMock(...args),
}));

vi.mock('../services/metrics', () => ({
  trackMetric: (...args) => trackMetricMock(...args),
}));

const question = {
  round_id: 'round-1',
  image_url: 'https://static.inaturalist.org/photos/1/medium.jpeg',
  image_urls: ['https://media.inaturaquizz.com/media/photos/1/medium.webp'],
  image_meta: [{ width: 1200, height: 800 }],
  bonne_reponse: {
    id: 1,
    name: 'Phalacrocorax carbo',
    preferred_common_name: 'Grand Cormoran',
    wikipedia_url: 'https://fr.wikipedia.org/wiki/Grand_Cormoran',
    url: 'https://www.inaturalist.org/taxa/1',
    default_photo: { url: 'https://example.com/cormorant.jpg' },
  },
};

const userAnswer = {
  id: 2,
  name: 'Anser erythropus',
  preferred_common_name: 'Oie naine',
  wikipedia_url: 'https://fr.wikipedia.org/wiki/Oie_naine',
  url: 'https://www.inaturalist.org/taxa/2',
  default_photo: { url: 'https://example.com/goose.jpg' },
};

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('RoundSummaryModal', () => {
  beforeEach(() => {
    fetchExplanationMock.mockReset();
    submitExplanationFeedbackMock.mockClear();
    getTaxonDetailsMock.mockClear();
    trackMetricMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders clean Coach naturaliste cards without duplicate header/text, and toggles attributed sources', async () => {
    fetchExplanationMock.mockResolvedValueOnce({
      mode: 'brief',
      confidence: 'model_guided',
      fallback: false,
      brief: {
        displayText: 'Silhouette droite et bec crochu',
        keyDifference: 'Silhouette droite et bec crochu',
        whyTempting: 'allure trapue proche au premier regard',
        nextLookFor: 'un long cou et un bec crochu',
        support: {
          level: 'model_guided',
          sourceIds: ['inat-desc-1'],
        },
        supportByField: {
          keyDifference: ['inat-desc-1'],
          whyTempting: [],
          nextLookFor: ['inat-desc-1'],
        },
      },
      sources: [
        {
          id: 'inat-desc-1',
          provider: 'inaturalist',
          kind: 'description',
          label: 'Grand Cormoran — iNaturalist',
          url: 'https://www.inaturalist.org/taxa/1',
          snippet: 'Silhouette droite, bec crochu, cou long.',
        },
        {
          id: 'gbif-tax-1',
          provider: 'gbif',
          kind: 'taxonomy',
          label: 'Grand Cormoran — GBIF',
          url: 'https://www.gbif.org/species/1',
          snippet: 'Même famille, genre différent.',
        },
      ],
    });

    render(
      <RoundSummaryModal
        status="lose"
        question={question}
        userAnswer={userAnswer}
        onNext={() => {}}
        explanationContext={{ correctId: 1, wrongId: 2 }}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('Silhouette droite et bec crochu')).toBeInTheDocument();
    });

    // Single header title (no duplicated eyebrow + headline) and no technical confidence badge
    expect(screen.getAllByText('Coach naturaliste')).toHaveLength(1);
    expect(screen.queryByText('Sources cohérentes')).not.toBeInTheDocument();

    // Key difference appears ONCE (no duplicated displayText paragraph above the 3 cards)
    expect(screen.getAllByText('Silhouette droite et bec crochu')).toHaveLength(1);

    // Compact Sources (1) button opens only attributed sources
    const sourcesBtn = screen.getByRole('button', { name: /Sources \(1\)/i });
    fireEvent.click(sourcesBtn);

    expect(screen.getByText('Grand Cormoran — iNaturalist')).toBeInTheDocument();
    expect(screen.queryByText('Grand Cormoran — GBIF')).not.toBeInTheDocument();

    // Feedback 👍 button submits once and locks
    const upBtn = screen.getByRole('button', { name: /Conseil utile/i });
    fireEvent.click(upBtn);
    expect(submitExplanationFeedbackMock).toHaveBeenCalledWith(
      expect.objectContaining({ correctId: 1, wrongId: 2, mediaType: 'photo', vote: 'up' })
    );
    expect(upBtn).toBeDisabled();
  });

  it('shows the generic hint badge when the brief request fails', async () => {
    fetchExplanationMock.mockRejectedValueOnce(new Error('timeout'));

    render(
      <RoundSummaryModal
        status="lose"
        question={question}
        userAnswer={userAnswer}
        onNext={() => {}}
        explanationContext={{ correctId: 1, wrongId: 2 }}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('Conseil générique')).toBeInTheDocument();
    });

    expect(screen.getByText(/Le repère rapide n'est pas disponible/)).toBeInTheDocument();
    // No disabled Sources button when there are 0 sources
    expect(screen.queryByRole('button', { name: /Sources/i })).not.toBeInTheDocument();
  });

  it('keeps loading the brief explanation until the server responds', async () => {
    vi.useFakeTimers();
    const deferredBrief = createDeferred();

    fetchExplanationMock.mockImplementationOnce(() => deferredBrief.promise);

    render(
      <RoundSummaryModal
        status="lose"
        question={question}
        userAnswer={userAnswer}
        onNext={() => {}}
        explanationContext={{ correctId: 1, wrongId: 2 }}
      />
    );

    expect(document.querySelector('.explanation-brief-loading')).not.toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });

    expect(screen.queryByText('Conseil générique')).not.toBeInTheDocument();
    expect(document.querySelector('.explanation-brief-loading')).not.toBeNull();

    await act(async () => {
      deferredBrief.resolve({
        mode: 'brief',
        confidence: 'grounded',
        fallback: false,
        brief: {
          displayText: 'Silhouette droite et bec crochu.',
          keyDifference: 'Silhouette droite et bec crochu.',
          whyTempting: 'allure trapue proche au premier regard',
          nextLookFor: 'un long cou et un bec crochu',
          support: {
            level: 'grounded',
            sourceIds: ['inat-desc-1'],
          },
          supportByField: {
            keyDifference: ['inat-desc-1'],
            whyTempting: [],
            nextLookFor: ['inat-desc-1'],
          },
        },
        sources: [
          {
            id: 'inat-desc-1',
            provider: 'inaturalist',
            kind: 'description',
            label: 'Grand Cormoran — iNaturalist',
            url: 'https://www.inaturalist.org/taxa/1',
            snippet: 'Silhouette droite, bec crochu, cou long.',
          },
        ],
      });
      await Promise.resolve();
    });

    expect(screen.getByText('Silhouette droite et bec crochu.')).toBeInTheDocument();
    expect(screen.queryByText('Conseil générique')).not.toBeInTheDocument();
  });

  it('falls back to question.image_urls[0] when bonne_reponse.default_photo is missing', () => {
    const questionWithoutTaxonPhoto = {
      ...question,
      bonne_reponse: {
        ...question.bonne_reponse,
        default_photo: null,
      },
    };

    render(
      <RoundSummaryModal
        status="win"
        question={questionWithoutTaxonPhoto}
        userAnswer={null}
        onNext={() => {}}
      />
    );

    const img = screen.getByAltText('Grand Cormoran');
    expect(img).toHaveAttribute('src', 'https://media.inaturaquizz.com/media/photos/1/medium.webp');
  });

  it('does not trigger onNext when pressing Enter on a secondary button inside the modal', async () => {
    const onNext = vi.fn();
    fetchExplanationMock.mockResolvedValueOnce({
      mode: 'brief',
      confidence: 'grounded',
      fallback: false,
      brief: {
        displayText: 'Silhouette droite et bec crochu.',
        keyDifference: 'Silhouette droite et bec crochu.',
        whyTempting: 'allure trapue proche',
        nextLookFor: 'bec crochu',
        support: { level: 'grounded', sourceIds: [] },
        supportByField: { keyDifference: [], whyTempting: [], nextLookFor: [] },
      },
      sources: [],
    });

    render(
      <RoundSummaryModal
        status="lose"
        question={question}
        userAnswer={userAnswer}
        onNext={onNext}
        explanationContext={{ correctId: 1, wrongId: 2 }}
      />
    );

    const upBtn = await screen.findByRole('button', { name: /Conseil utile/i });
    fireEvent.keyDown(upBtn, { key: 'Enter' });
    expect(onNext).not.toHaveBeenCalled();

    // Pressing Enter on window/body still advances to the next question
    fireEvent.keyDown(document.body, { key: 'Enter' });
    expect(onNext).toHaveBeenCalledTimes(1);
  });
});
