import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useLanguage } from '../context/LanguageContext.jsx';
import './LegalPage.css';

const LegalPage = () => {
  const { t } = useLanguage();
  const { hash } = useLocation();

  /* Auto-scroll to anchor (#cgu, #privacy) */
  useEffect(() => {
    if (hash) {
      const el = document.getElementById(hash.replace('#', ''));
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      window.scrollTo(0, 0);
    }
  }, [hash]);

  return (
    <div className="screen legal-screen">
      <h1 className="legal-title">{t('legal.page_title', {}, 'Mentions légales')}</h1>

      {/* ── Mentions légales ── */}
      <section className="legal-section" id="mentions">
        <h2>{t('legal.legal_notice_title', {}, 'Mentions légales')}</h2>
        <p>{t('legal.project_description', {}, "iNaturaQuizz est un projet éducatif open source à but non lucratif visant à sensibiliser le public à la biodiversité. Ce projet n'est affilié à aucune entreprise commerciale.")}</p>
        <p>{t('legal.hosting', {}, "L'application est hébergée sur Cloudflare Pages & R2 (front-end et médias sous licences Creative Commons) ainsi que sur Fly.io en Europe (région Paris cdg pour l'API).")}</p>
      </section>

      {/* ── CGU ── */}
      <section className="legal-section" id="cgu">
        <h2>{t('legal.terms_title', {}, "Conditions Générales d'Utilisation")}</h2>
        <p>{t('legal.terms_intro', {}, "En utilisant iNaturaQuizz, tu acceptes les conditions suivantes :")}</p>
        <ul>
          <li>{t('legal.terms_1', {}, "L'application est fournie « en l'état » sans garantie d'aucune sorte.")}</li>
          <li>{t('legal.terms_2', {}, "Les contenus (photos, sons, noms d'espèces) proviennent d'iNaturalist et de ses contributeurs.")}</li>
          <li>{t('legal.terms_3', {}, "L'application est gratuite et le restera. Aucune donnée n'est vendue.")}</li>
          <li>{t('legal.terms_4', {}, "L'utilisation à des fins commerciales du contenu nécessite l'accord des auteurs originaux.")}</li>
        </ul>
      </section>

      {/* ── Vie privée & RGPD ── */}
      <section className="legal-section" id="privacy">
        <h2>{t('legal.privacy_title', {}, 'Politique de confidentialité & RGPD')}</h2>
        <h3>{t('legal.data_collected_title', {}, 'Données collectées')}</h3>
        <ul>
          <li>{t('legal.data_1', {}, "Mode anonyme (par défaut) : ta progression de jeu est stockée localement dans ton navigateur (IndexedDB) et tes préférences (langue, thème, mode) dans localStorage.")}</li>
          <li>{t('legal.data_account', {}, "Compte cloud (100 % optionnel) : si tu actives la synchronisation, ton adresse email, ton profil, ta collection d'espèces, tes succès et tes packs sauvegardés sont stockés dans notre base Supabase hébergée en Union Européenne (Paris, eu-west-3).")}</li>
          <li>{t('legal.data_2', {}, "Signalements de bug (si tu utilises le formulaire) : description, URL courante, navigateur, horodatage et empreinte IP anti-abus. Rétention limitée et purge automatique.")}</li>
          <li>{t('legal.data_3', {}, "Métriques produit first-party (ouverture app, début/fin de partie, erreurs API/client) sous identifiant pseudonyme, sans aucun cookie publicitaire.")}</li>
        </ul>
        <h3>{t('legal.subprocessors_title', {}, 'Sous-traitants & services tiers')}</h3>
        <ul>
          <li>{t('legal.subprocessors_supabase', {}, "Supabase (Union Européenne — eu-west-3, Paris) : authentification et base de données Postgres pour la synchronisation cloud optionnelle.")}</li>
          <li>{t('legal.subprocessors_resend', {}, "Resend : envoi transactionnel des liens de connexion magiques et codes OTP par email (uniquement lorsque tu demandes une connexion par email).")}</li>
          <li>{t('legal.subprocessors_gemini', {}, "Google Gemini (Coach Naturaliste IA) : génération d'explications pédagogiques sur demande. Aucun identifiant personnel ni email n'est transmis — uniquement les noms d'espèces et le contexte pédagogique de la question.")}</li>
        </ul>
        <h3>{t('legal.no_tracking_title', {}, 'Absence de suivi')}</h3>
        <p>{t('legal.no_tracking', {}, "iNaturaQuizz n'utilise aucun cookie tiers, aucun pixel de suivi publicitaire, aucun SDK analytics tiers (pas de Google Analytics, pas de Facebook Pixel). Aucune donnée n'est vendue ni partagée à des fins marketing.")}</p>
        <h3>{t('legal.your_rights_title', {}, 'Tes droits RGPD')}</h3>
        <p>{t('legal.your_rights', {}, "Conformément au RGPD, tu disposes d'un droit d'accès, de portabilité et d'effacement : tu peux exporter toutes tes données en JSON et supprimer définitivement ton compte cloud et tes données locales en un clic depuis ton Profil, ou effacer les données du site dans ton navigateur.")}</p>
      </section>

      {/* ── Attribution iNaturalist ── */}
      <section className="legal-section" id="attribution">
        <h2>{t('legal.attribution_title', {}, 'Attribution & Crédits')}</h2>
        <p>{t('legal.inat_credit', {}, "Les données naturalistes (photos, observations, taxonomie) sont fournies par l'API iNaturalist. iNaturalist est une initiative conjointe de la California Academy of Sciences et de la National Geographic Society.")}</p>
        <p>{t('legal.photo_license', {}, "Les photos d'espèces sont soumises aux licences Creative Commons choisies par leurs auteurs (CC BY, CC BY-NC, etc.). L'attribution est affichée avec chaque photo dans le jeu.")}</p>
        <p>
          <a href="https://www.inaturalist.org" target="_blank" rel="noopener noreferrer" className="legal-external-link">
            inaturalist.org
          </a>
          {' — '}
          <a href="https://www.inaturalist.org/pages/terms" target="_blank" rel="noopener noreferrer" className="legal-external-link">
            {t('legal.inat_terms_link', {}, "Conditions d'utilisation d'iNaturalist")}
          </a>
        </p>
      </section>
    </div>
  );
};

export default LegalPage;
