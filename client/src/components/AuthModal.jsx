import { useState } from 'react';
import Modal from './Modal';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import './AuthModal.css';

function GoogleLogo() {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24">
      <path
        fill="#EA4335"
        d="M12 10.2v3.9h5.4c-.2 1.2-1.4 3.6-5.4 3.6-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.7 3.1 14.6 2.2 12 2.2 6.6 2.2 2.2 6.6 2.2 12S6.6 21.8 12 21.8c6.9 0 9.6-4.8 9.6-7.3 0-.5-.1-.9-.1-1.3H12z"
      />
    </svg>
  );
}

export default function AuthModal({ onClose }) {
  const { t } = useLanguage();
  const { isGoogleEnabled, signInWithGoogle, sendMagicLink, verifyEmailOtp } = useAuth();

  const [email, setEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [step, setStep] = useState('email'); // email | sent
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const handleGoogleClick = async () => {
    setErrorMsg('');
    setBusy(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      setErrorMsg(err?.message || t('auth.error_generic', {}, 'Connexion impossible. Réessayez.'));
      setBusy(false);
    }
  };

  const handleSendEmail = async (e) => {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed || !trimmed.includes('@')) {
      setErrorMsg(t('auth.error_invalid_email', {}, 'Veuillez saisir une adresse email valide.'));
      return;
    }
    setErrorMsg('');
    setBusy(true);
    try {
      await sendMagicLink(trimmed);
      setStep('sent');
    } catch (err) {
      setErrorMsg(err?.message || t('auth.error_send_failed', {}, "Impossible d'envoyer le lien."));
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyOtp = async (e) => {
    e.preventDefault();
    const cleanCode = otpCode.replace(/\s+/g, '');
    if (cleanCode.length < 6) {
      setErrorMsg(t('auth.error_invalid_code', {}, 'Saisissez le code à 6 chiffres reçu par email.'));
      return;
    }
    setErrorMsg('');
    setBusy(true);
    try {
      await verifyEmailOtp(email.trim(), cleanCode);
      onClose?.();
    } catch (err) {
      setErrorMsg(err?.message || t('auth.error_invalid_code', {}, 'Code invalide ou expiré.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose}>
      <div className="auth-modal">
        <h2 className="auth-modal-title">
          {t('auth.modal_title', {}, 'Synchroniser ma progression')}
        </h2>
        <p className="auth-modal-subtitle">
          {t(
            'auth.modal_subtitle',
            {},
            'Retrouvez votre collection, vos badges et vos packs sur tous vos appareils. Compte privé et 100 % optionnel.'
          )}
        </p>

        {errorMsg && (
          <div className="auth-modal-alert auth-modal-alert--error" role="alert">
            {errorMsg}
          </div>
        )}

        {step === 'email' ? (
          <>
            {isGoogleEnabled && (
              <>
                <button
                  type="button"
                  className="auth-google-btn"
                  onClick={handleGoogleClick}
                  disabled={busy}
                >
                  <GoogleLogo />
                  <span>{t('auth.continue_google', {}, 'Continuer avec Google')}</span>
                </button>

                <div className="auth-divider" aria-hidden="true">
                  <span>{t('auth.or_divider', {}, 'ou par email')}</span>
                </div>
              </>
            )}

            <form className="auth-form" onSubmit={handleSendEmail} noValidate>
              <label className="auth-label" htmlFor="auth-email-input">
                {t('auth.email_label', {}, 'Adresse email')}
              </label>
              <input
                id="auth-email-input"
                type="email"
                className="auth-input"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t('auth.email_placeholder', {}, 'vous@exemple.com')}
                autoComplete="email"
                inputMode="email"
                required
                disabled={busy}
              />
              <button type="submit" className="btn btn--primary auth-submit-btn" disabled={busy}>
                {busy
                  ? t('auth.sending', {}, 'Envoi en cours…')
                  : t('auth.send_magic_link', {}, 'Recevoir un lien de connexion')}
              </button>
            </form>
          </>
        ) : (
          <div className="auth-sent-state">
            <div className="auth-modal-alert auth-modal-alert--info" role="status">
              {t(
                'auth.link_sent_info',
                { email: email.trim() },
                `Email envoyé à ${email.trim()}. Cliquez sur le lien dans votre boîte de réception ou entrez le code à 6 chiffres ci-dessous.`
              )}
            </div>

            <form className="auth-form" onSubmit={handleVerifyOtp} noValidate>
              <label className="auth-label" htmlFor="auth-otp-input">
                {t('auth.otp_label', {}, 'Code de vérification (6 chiffres)')}
              </label>
              <input
                id="auth-otp-input"
                type="text"
                className="auth-input auth-otp-input"
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value.replace(/[^\d]/g, '').slice(0, 8))}
                placeholder="123456"
                inputMode="numeric"
                autoComplete="one-time-code"
                disabled={busy}
              />
              <button
                type="submit"
                className="btn btn--primary auth-submit-btn"
                disabled={busy || otpCode.trim().length < 6}
              >
                {busy
                  ? t('auth.verifying', {}, 'Vérification…')
                  : t('auth.verify_code', {}, 'Valider le code')}
              </button>
            </form>

            <button
              type="button"
              className="auth-back-link"
              onClick={() => {
                setStep('email');
                setOtpCode('');
                setErrorMsg('');
              }}
              disabled={busy}
            >
              {t('auth.change_email', {}, 'Utiliser une autre adresse email')}
            </button>
          </div>
        )}

        <p className="auth-privacy-note">
          {t(
            'auth.privacy_note',
            {},
            'Aucun mot de passe, aucun profil public, export JSON et suppression en 1 clic à tout moment.'
          )}
        </p>
      </div>
    </Modal>
  );
}
