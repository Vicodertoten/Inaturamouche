import { useState } from 'react';
import Modal from './Modal';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import './AuthModal.css';

function GoogleLogo() {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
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
      setErrorMsg(err?.message || t('auth.error_generic', {}, 'Connexion impossible. Réessaie.'));
      setBusy(false);
    }
  };

  const handleSendEmail = async (e) => {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed || !trimmed.includes('@')) {
      setErrorMsg(t('auth.error_invalid_email', {}, 'Saisis une adresse email valide.'));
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
      setErrorMsg(t('auth.error_invalid_code', {}, 'Saisis le code à 6 chiffres reçu par email.'));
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
            'Retrouve ta collection, tes badges et tes packs sur tous tes appareils. Compte privé et 100 % optionnel.'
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
                placeholder={t('auth.email_placeholder', {}, 'toi@exemple.com')}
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
                `Email envoyé à ${email.trim()}. Clique sur le lien dans ta boîte de réception ou saisis le code à 6 chiffres ci-dessous.`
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
