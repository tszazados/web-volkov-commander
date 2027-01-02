// @ts-check
/*
 * A megszakadt kapcsolat. Ami közben másolódott, az nem veszik el: a kérést egy ideig újra próbáljuk, és ha akkor
 * sem megy, a felhasználó később is folytathatja (uploads.js).
 */

const FIRST_WAIT = 1000;
const LONGEST_WAIT = 15000;
const PATIENCE = 10 * 60000; // ennyi várakozás után megkérdezzük a felhasználót
/** Az átjárók és a túlterhelt tárhelyek válaszai: a kérés el sem jutott a programig. */
const TEMPORARY = [408, 425, 429, 502, 503, 504, 508, 520, 521, 522, 523, 524];

export class ConnectionLost extends Error {
  /** @param {string} message @param {boolean} [hopeless] hiába várunk, a felhasználónak kell tennie valamit (pl. belépni) */
  constructor(message, hopeless = false) {
    super(message);
    this.hopeless = hopeless;
  }
}

/** A saját gépen nincs hozzá jog, de egy rendszergazda engedélyével menne (permits.js). */
export class PermitNeeded extends Error {}

/** A hibaválaszból a kivétel. @param {number} status @param {{ error?: string, lost?: boolean, permit?: boolean }} data @param {string} name ki válaszolt */
export function problemOf(status, data, name) {
  // A 413 a tárhely webszerveréé, nem a miénk: nála kisebb a határ.
  const message = data.error ?? (status === 413 ? "The web server doesn't accept this much data at once (413)" : `${name} error (${status})`);
  if (data.permit) return new PermitNeeded(message);
  const expired = status === 401;
  return data.lost || expired || (!data.error && TEMPORARY.includes(status)) ? new ConnectionLost(message, expired) : new Error(message);
}

/** Várakozás; ha visszajön a hálózat, nem várja ki. @param {number} time @param {AbortSignal} signal @returns {Promise<void>} */
const pause = (time, signal) => new Promise((resolve, reject) => {
  const finish = () => {
    clearTimeout(timer);
    globalThis.removeEventListener?.("online", finish);
    signal.removeEventListener("abort", finish);
    if (signal.aborted) reject(signal.reason);
    else resolve();
  };
  const timer = setTimeout(finish, time);
  globalThis.addEventListener?.("online", finish);
  signal.addEventListener("abort", finish);
});

/**
 * Egy megismételhető kérés: ha a kapcsolat szakad meg, egyre ritkábban újra próbálja.
 * @template T @param {(attempt: number) => Promise<T>} work @param {AbortSignal} signal
 * @param {(message: string) => void} onWait @param {number} [patience] @param {number} [first] @returns {Promise<T>}
 */
export async function retrying(work, signal, onWait, patience = PATIENCE, first = FIRST_WAIT) {
  let waited = 0; // csak a várakozás számít, az nem, amíg a gép aludt
  for (let attempt = 0; ; attempt++) {
    try {
      return await work(attempt);
    } catch (error) {
      if (!(error instanceof ConnectionLost) || error.hopeless || signal.aborted || waited >= patience) throw error;
      onWait(error.message);
      const wait = Math.min(first * 2 ** attempt, LONGEST_WAIT);
      waited += wait;
      await pause(wait, signal);
    }
  }
}
