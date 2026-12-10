import { useEffect } from 'react';

/**
 * Syncs permanent shield state and lobby baseline XP from the player profile.
 * Never overwrites `initialSessionXP` during an active game or on the end screen,
 * so EndScreen always has the exact pre-session XP baseline.
 */
export function useGameProfileSync({
  profile,
  isGameActive = false,
  isGameOver = false,
  setHasPermanentShield,
  setInitialSessionXP,
}) {
  useEffect(() => {
    if (!profile) return;
    setHasPermanentShield(false);
    if (!isGameActive && !isGameOver) {
      setInitialSessionXP(profile?.xp || 0);
    }
  }, [profile, isGameActive, isGameOver, setHasPermanentShield, setInitialSessionXP]);
}
