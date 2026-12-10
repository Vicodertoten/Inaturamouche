import { useCallback, useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { decodeCollectionSnapshot } from '../utils/collectionShare';
import { getTaxaByIds } from '../services/api';
import { getSizedImageUrl, isR2MediaUrl } from '../utils/imageUtils';
import { useLanguage } from '../context/LanguageContext.jsx';
import { LeafMarkIcon, MasteryBadgeIcon } from '../components/UiIcons';
import './SharedCollectionPage.css';

const HYDRATE_LIMIT = 40;

const SharedCollectionPage = () => {
  const { token } = useParams();
  const navigate = useNavigate();
  const { t, language, getTaxonDisplayNames } = useLanguage();
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState(false);
  const [taxaById, setTaxaById] = useState({});

  const decodeSnapshot = useCallback(() => {
    if (!token) {
      setError(true);
      setSnapshot(null);
      return;
    }
    const decoded = decodeCollectionSnapshot(token);
    if (!decoded) {
      setError(true);
      setSnapshot(null);
      return;
    }
    setError(false);
    setSnapshot(decoded);
  }, [token]);

  useEffect(() => {
    decodeSnapshot();
  }, [decodeSnapshot]);

  // Hydrate species names & photos locally from SQLite / API (top 40 species)
  useEffect(() => {
    let active = true;
    const rows = snapshot?.s;
    if (!Array.isArray(rows) || rows.length === 0) return () => {};
    const ids = rows.slice(0, HYDRATE_LIMIT).map(([id]) => id).filter(Boolean);
    if (ids.length === 0) return () => {};

    getTaxaByIds(ids, language)
      .then((taxa) => {
        if (!active || !Array.isArray(taxa)) return;
        const map = {};
        for (const taxon of taxa) {
          if (taxon?.id) map[String(taxon.id)] = taxon;
        }
        setTaxaById(map);
      })
      .catch(() => {
        // Offline / error fallback keeps #id display cleanly
      });

    return () => {
      active = false;
    };
  }, [snapshot, language]);

  if (error) {
    return (
      <div className="screen shared-collection-screen">
        <div className="card">
          <h1>{t('collection_share.invalid', {}, 'Collection introuvable')}</h1>
          <p>{t('collection_share.invalid_text', {}, "Ce lien de collection n'est pas valide.")}</p>
          <button type="button" className="btn btn--primary" onClick={() => navigate('/')}>
            {t('common.home', {}, 'Accueil')}
          </button>
        </div>
      </div>
    );
  }

  if (!snapshot) {
    return (
      <div className="screen shared-collection-screen">
        <div className="card shared-collection-card shared-status-card" role="status" aria-live="polite">
          <div className="shared-status-spinner" aria-hidden="true" />
          <h1 className="shared-status-title">
            {t('collection_share.loading_title', {}, 'Chargement de la collection…')}
          </h1>
          <p className="shared-status-text">
            {t('collection_share.loading_text', {}, 'Décodage du lien partagé.')}
          </p>
          <button type="button" className="btn btn--secondary" onClick={decodeSnapshot}>
            {t('common.retry', {}, 'Réessayer')}
          </button>
        </div>
      </div>
    );
  }

  const speciesCount = snapshot.s?.length || 0;

  return (
    <div className="screen shared-collection-screen">
      <div className="card shared-collection-card">
        <div className="shared-header">
          <h1 className="shared-name">{snapshot.n}</h1>
          <div className="shared-meta">
            <span className="shared-level">
              {t('collection_share.level_badge', { level: snapshot.l }, `Niveau ${snapshot.l}`)}
            </span>
            <span className="shared-xp">{snapshot.x} XP</span>
            <span className="shared-games">
              {t('collection_share.games_badge', { count: snapshot.g }, `${snapshot.g} parties`)}
            </span>
          </div>
        </div>

        <h2 className="section-title">
          {t(
            'collection_share.species_title',
            { count: speciesCount },
            `${speciesCount} espèces découvertes`
          )}
        </h2>

        {speciesCount > 0 ? (
          <ul className="shared-species-list">
            {snapshot.s.map(([id, correct, encounters]) => {
              const masteryIdx = Math.min(Math.floor(correct / 3), 4);
              const taxon = taxaById[String(id)];
              const names = taxon ? getTaxonDisplayNames(taxon) : null;
              const rawPhoto =
                taxon?.default_photo?.small_url ||
                taxon?.default_photo?.square_url ||
                taxon?.default_photo?.medium_url ||
                taxon?.default_photo?.url ||
                null;
              const thumbUrl = rawPhoto ? getSizedImageUrl(rawPhoto, 'small') : null;

              return (
                <li key={id} className="shared-species-item">
                  {thumbUrl ? (
                    <img
                      src={thumbUrl}
                      alt={names?.primary || `#${id}`}
                      className="shared-species-thumb"
                      crossOrigin={isR2MediaUrl(thumbUrl) ? 'anonymous' : undefined}
                      loading="lazy"
                      decoding="async"
                    />
                  ) : (
                    <span className="shared-species-mastery" aria-hidden="true">
                      {masteryIdx > 0 ? <MasteryBadgeIcon level={masteryIdx} /> : <LeafMarkIcon />}
                    </span>
                  )}
                  <div className="shared-species-names">
                    {names?.primary ? (
                      <>
                        <span className="shared-species-common">{names.primary}</span>
                        {names.secondary && (
                          <em className="shared-species-sci">{names.secondary}</em>
                        )}
                      </>
                    ) : (
                      <span className="shared-species-id">#{id}</span>
                    )}
                  </div>
                  <span className="shared-species-stats">
                    {t(
                      'collection_share.encounters_stat',
                      { correct, encounters },
                      `${correct} / ${encounters} rencontres`
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="shared-empty">{t('collection_share.empty', {}, 'Aucune espèce pour le moment.')}</p>
        )}

        <div className="shared-actions">
          <button type="button" className="btn btn--primary" onClick={() => navigate('/')}>
            {t('collection_share.play_too', {}, 'Jouer aussi !')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default SharedCollectionPage;
