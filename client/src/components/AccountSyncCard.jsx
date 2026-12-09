import { useState } from 'react';
import Modal from './Modal';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { notify } from '../services/notifications';
import './AccountSyncCard.css';

export default function AccountSyncCard() {
  const { t } = useLanguage();
  const {
    isConfigured,
    isAuthenticated,
    authStatus,
    user,
    syncStatus,
    lastSyncedAt,
    openAuthModal,
    syncNow,
    exportAccountData,
    signOut,
    deleteAccount,
  } = useAuth();

  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [busyAction, setBusyAction] = useState(null); // sync | export | signout | delete

  if (!isConfigured) {
    return null;
  }

  const confirmWord = t('account.delete_confirm_word', {}, 'SUPPRIMER').toUpperCase();
  const isDeleteConfirmed =
    deleteConfirmText.trim().toUpperCase() === confirmWord ||
    deleteConfirmText.trim().toUpperCase() === 'DELETE';

  const statusLabel = (() => {
    if (syncStatus === 'syncing') return t('account.status_syncing', {}, 'Synchronisation…');
    if (syncStatus === 'synced') return t('account.status_synced', {}, 'Synchronisé');
    if (syncStatus === 'offline') return t('account.status_offline', {}, 'Hors-ligne');
    if (syncStatus === 'error') return t('account.status_error', {}, 'Sync en attente');
    return t('account.status_ready', {}, 'Connecté');
  })();

  const formattedLastSync = lastSyncedAt
    ? new Date(lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : null;

  const handleSync = async () => {
    setBusyAction('sync');
    try {
      await syncNow();
    } finally {
      setBusyAction(null);
    }
  };

  const handleExport = async () => {
    setBusyAction('export');
    try {
      await exportAccountData();
    } finally {
      setBusyAction(null);
    }
  };

  const handleSignOut = async () => {
    setBusyAction('signout');
    try {
      await signOut();
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!isDeleteConfirmed) return;
    setBusyAction('delete');
    try {
      await deleteAccount();
      setIsDeleteModalOpen(false);
      setDeleteConfirmText('');
    } catch (err) {
      notify(
        err?.message ||
          t('account.delete_error', {}, 'Impossible de supprimer le compte pour le moment.'),
        { type: 'error' }
      );
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="profile-section account-sync-card">
      <div className="account-sync-header">
        <h3>{t('account.section_title', {}, 'Synchronisation cloud')}</h3>
        {isAuthenticated && (
          <span className={`account-sync-badge account-sync-badge--${syncStatus}`}>
            <span className="account-sync-dot" aria-hidden="true" />
            {statusLabel}
          </span>
        )}
      </div>

      {authStatus === 'loading' ? (
        <p className="account-sync-desc">
          {t('account.checking_session', {}, 'Vérification de votre session…')}
        </p>
      ) : !isAuthenticated ? (
        <div className="account-sync-anon">
          <p className="account-sync-desc">
            {t(
              'account.anon_description',
              {},
              'Votre progression est enregistrée sur cet appareil. Connectez-vous gratuitement pour la synchroniser entre mobile et ordinateur.'
            )}
          </p>
          <button
            type="button"
            className="btn btn--primary account-connect-btn"
            onClick={openAuthModal}
          >
            {t('account.connect_cta', {}, 'Se connecter / Synchroniser')}
          </button>
        </div>
      ) : (
        <div className="account-sync-connected">
          <div className="account-identity-row">
            <span className="account-email">{user?.email || t('account.signed_in', {}, 'Compte connecté')}</span>
            {formattedLastSync && (
              <span className="account-last-sync">
                {t('account.last_sync_at', { time: formattedLastSync }, `Dernière sync : ${formattedLastSync}`)}
              </span>
            )}
          </div>

          <div className="account-actions-grid">
            <button
              type="button"
              className="action-button account-action-btn"
              onClick={handleSync}
              disabled={busyAction !== null}
            >
              {busyAction === 'sync'
                ? t('account.status_syncing', {}, 'Synchronisation…')
                : t('account.sync_now', {}, 'Synchroniser')}
            </button>
            <button
              type="button"
              className="action-button account-action-btn"
              onClick={handleExport}
              disabled={busyAction !== null}
            >
              {busyAction === 'export'
                ? t('account.exporting', {}, 'Export…')
                : t('account.export_json', {}, 'Exporter mes données (JSON)')}
            </button>
            <button
              type="button"
              className="action-button account-action-btn"
              onClick={handleSignOut}
              disabled={busyAction !== null}
            >
              {busyAction === 'signout'
                ? t('account.signing_out', {}, 'Déconnexion…')
                : t('account.sign_out', {}, 'Se déconnecter')}
            </button>
          </div>

          <p className="account-signout-hint">
            {t(
              'account.signout_hint',
              {},
              'La déconnexion efface automatiquement votre progression locale de cet appareil pour protéger votre vie privée.'
            )}
          </p>

          <div className="account-danger-zone">
            <button
              type="button"
              className="action-button reset-profile-button account-delete-btn"
              onClick={() => setIsDeleteModalOpen(true)}
              disabled={busyAction !== null}
            >
              {t('account.delete_button', {}, 'Supprimer mon compte')}
            </button>
          </div>
        </div>
      )}

      {isDeleteModalOpen && (
        <Modal
          onClose={() => {
            if (busyAction === 'delete') return;
            setIsDeleteModalOpen(false);
            setDeleteConfirmText('');
          }}
        >
          <h3 className="modal-title">
            {t('account.delete_modal_title', {}, 'Supprimer définitivement mon compte')}
          </h3>
          <p>
            {t(
              'account.delete_modal_desc',
              {},
              'Cette action est irréversible : votre compte, votre profil, votre collection et vos packs seront définitivement supprimés du cloud et de cet appareil.'
            )}
          </p>
          <p className="account-delete-prompt">
            {t(
              'account.delete_type_confirm',
              { word: confirmWord },
              `Tapez ${confirmWord} pour confirmer :`
            )}
          </p>
          <input
            type="text"
            className="auth-input account-delete-input"
            value={deleteConfirmText}
            onChange={(e) => setDeleteConfirmText(e.target.value)}
            placeholder={confirmWord}
            autoComplete="off"
            spellCheck={false}
            disabled={busyAction === 'delete'}
          />
          <div className="modal-actions">
            <button
              type="button"
              className="action-button reset-profile-button"
              onClick={handleConfirmDelete}
              disabled={!isDeleteConfirmed || busyAction === 'delete'}
            >
              {busyAction === 'delete'
                ? t('account.deleting', {}, 'Suppression…')
                : t('account.delete_confirm_cta', {}, 'Supprimer définitivement')}
            </button>
            <button
              type="button"
              className="action-button modal-cancel-button"
              onClick={() => {
                setIsDeleteModalOpen(false);
                setDeleteConfirmText('');
              }}
              disabled={busyAction === 'delete'}
            >
              {t('common.cancel')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
