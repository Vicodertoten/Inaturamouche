import React, { act } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import RoundSummaryModal from '../components/RoundSummaryModal.jsx';

const fetchExplanationMock = vi.fn();
const submitExplanationFeedbackMock = vi.fn(async () => ({ ok: true }));
const trackMetricMock = vi.fn();

vi.mock('../shared/ui', () => ({
  BottomSheet: ({ children }) => <div>{children}</div>,
}));

vi.mock('../context/LanguageContext.jsx', () => ({
  useLanguage: () => ({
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
  }),
}));

vi.mock('../services/api', () => ({
  fetchExplanation: (...args) => fetchExplanationMock(...args),
  submitExplanationFeedback: (...args) => submitExplanationFeedbackMock(...args),
  getTaxonDetails: vi.fn(async () => null),
}));

vi.mock('../services/metrics', () => ({
  trackMetric: (...args) => trackMetricMock(...args),
}));

const question = {
  round_id: 'round-1',
  image_url: 'https://static.inaturalist.org/photos/1/medium.jpeg',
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
    trackMetricMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows only attributed sources in the brief summary and source list', async () => {
    fetchExplanationMock.mockResolvedValueOnce({
      mode: 'brief',
      confidence: 'model_guided',
      fallback: false,
      brief: {
        displayText: 'Compare la silhouette droite et le bec crochu.',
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
      expect(screen.getByText('Compare la silhouette droite et le bec crochu.')).toBeInTheDocument();
    });

    expect(screen.getByText(/1 source/)).toBeInTheDocument();
    expect(screen.getByText(/iNaturalist/)).toBeInTheDocument();
    expect(screen.queryByText(/GBIF/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Voir les sources/i }));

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
    expect(screen.queryByText(/Le repere rapide n'est pas disponible/)).not.toBeInTheDocument();
    expect(document.querySelector('.explanation-brief-loading')).not.toBeNull();

    await act(async () => {
      deferredBrief.resolve({
        mode: 'brief',
        confidence: 'grounded',
        fallback: false,
        brief: {
          displayText: 'Compare la silhouette droite et le bec crochu.',
          keyDifference: 'Silhouette droite et bec crochu',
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

    expect(screen.getByText('Compare la silhouette droite et le bec crochu.')).toBeInTheDocument();
    expect(screen.queryByText('Conseil générique')).not.toBeInTheDocument();
  });

  it('hides the removed full photo analysis button (single AI mode)', async () => {
    fetchExplanationMock.mockResolvedValueOnce({
      mode: 'brief',
      confidence: 'model_guided',
      fallback: false,
      trace_id: 'trace-brief',
      pair_key: 'round-1:1:2:brief',
      brief: {
        displayText: 'Compare la silhouette droite et le bec crochu.',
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
      expect(screen.getByText('Sources cohérentes')).toBeInTheDocument();
    });

    expect(screen.queryByRole('button', { name: /Analyser cette photo/i })).not.toBeInTheDocument();
  });
});
