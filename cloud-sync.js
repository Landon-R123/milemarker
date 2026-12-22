(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const app = window.Milemarker;
  const config = window.MILEMARKER_SUPABASE || {};
  const configured = typeof config.url === 'string' && /^https:\/\//i.test(config.url) && !config.url.includes('YOUR_SUPABASE') && typeof config.anonKey === 'string' && config.anonKey.length > 20 && !config.anonKey.includes('YOUR_SUPABASE');
  const authForm = $('auth-form');
  const accountPanel = $('cloud-account');
  const configWarning = $('cloud-config-warning');
  const statusEl = $('cloud-status');
  const signInButton = $('sign-in-btn');
  const createButton = $('create-account-btn');
  const resetButton = $('reset-password-btn');
  const syncButton = $('sync-now-btn');
  const signOutButton = $('sign-out-btn');
  const ownerCountPanel = $('owner-count');
  const ownerCountValue = $('owner-count-value');
  const ownerCountRefresh = $('owner-count-refresh');

  function setStatus(message, kind = '') {
    statusEl.textContent = message;
    statusEl.classList.toggle('error', kind === 'error');
    statusEl.classList.toggle('success', kind === 'success');
  }
  function showSignedOut() {
    authForm.hidden = false;
    accountPanel.hidden = true;
    if (ownerCountPanel) ownerCountPanel.hidden = true;
    if (ownerCountValue) ownerCountValue.textContent = '';
    signInButton.textContent = 'Sign in';
    signInButton.hidden = false;
    createButton.hidden = false;
    resetButton.hidden = false;
  }
  function showSignedIn(email) {
    authForm.hidden = true;
    accountPanel.hidden = false;
    $('cloud-user').textContent = email || 'Signed in';
  }
  function setBusy(busy) {
    [signInButton, createButton, resetButton, syncButton, signOutButton].forEach((button) => { if (button) button.disabled = busy; });
  }
  function credentials() {
    return { email: $('auth-email').value.trim(), password: $('auth-password').value };
  }
  function validCredentials() {
    const { email, password } = credentials();
    if (!email || !password) { setStatus('Enter your email and password.', 'error'); return false; }
    return true;
  }
  function errorText(error) { return error && error.message ? error.message : 'Please try again.'; }
  // Auth providers append their own fragment; a page anchor would produce ##
  // and prevent the client from recognizing the returned session.
  const authRedirectUrl = () => new URL('.', window.location.href).href;
  const recoveryRedirectUrl = () => `${authRedirectUrl()}?mode=recovery`;
  const initialUrl = new URL(window.location.href);
  const initialHash = new URLSearchParams(initialUrl.hash.slice(1));
  const resetLinkError = initialHash.has('error') || initialUrl.searchParams.has('error');
  const recoveryReturn = initialUrl.searchParams.get('mode') === 'recovery' ||
    initialHash.get('type') === 'recovery' ||
    initialHash.get('error_code') === 'otp_expired';
  const recoveryStorageKey = 'milemarker-password-recovery-user';
  function recoveryUserId() {
    try { return window.sessionStorage.getItem(recoveryStorageKey); } catch (_) { return null; }
  }
  function rememberRecoveryUser(uid) {
    try {
      if (uid) window.sessionStorage.setItem(recoveryStorageKey, uid);
      else window.sessionStorage.removeItem(recoveryStorageKey);
    } catch (_) { /* Recovery still works until the page is reloaded. */ }
  }
  function cleanRecoveryUrl(keepRecoveryMode) {
    try { window.history.replaceState(null, '', `${window.location.pathname}${keepRecoveryMode ? '?mode=recovery' : '#account'}`); } catch (_) { /* URL cleanup is best effort. */ }
  }
  function showAccountSection() {
    const section = $('account');
    if (section && typeof section.scrollIntoView === 'function') section.scrollIntoView({ block: 'start' });
  }

  if (!configured) {
    authForm.hidden = true;
    configWarning.textContent = 'Cloud login is not connected yet. Add your Supabase project URL and public key in cloud-config.js, then apply the SQL setup file. Until then, your tracker keeps saving on this device.';
    setStatus('Cloud setup needed · this device only');
    return;
  }
  if (!window.supabase || typeof window.supabase.createClient !== 'function') {
    authForm.hidden = true;
    configWarning.textContent = 'The cloud sign-in library could not load. The local tracker still works; check your internet connection and reload.';
    setStatus('Cloud sign-in library unavailable · this device only', 'error');
    return;
  }

  configWarning.hidden = true;
  const client = window.supabase.createClient(config.url, config.anonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });
  let currentUser = null;
  let activeAccountId = null;
  let recoveringPassword = recoveryReturn;
  let recoveryReady = false;
  let recoveryAccountId = null;
  let syncing = false;
  let syncRequested = false;
  let cloudReady = false;
  let pauseAutoSync = false;
  let syncTimer = null;
  let transitionCounter = 0;
  let localChangeRevision = 0;
  let syncPending = false;
  let pendingSyncAccountId = null;
  let ownerCountRequest = 0;

  function clearOwnerCount() {
    ownerCountRequest += 1;
    if (ownerCountPanel) ownerCountPanel.hidden = true;
    if (ownerCountValue) ownerCountValue.textContent = '';
  }
  async function loadOwnerCount() {
    if (!currentUser || recoveringPassword || !ownerCountPanel || !ownerCountValue) return;
    const uid = currentUser.id;
    const requestId = ++ownerCountRequest;
    try {
      const { data, error } = await client.rpc('milemarker_owner_registered_user_count_v1');
      if (requestId !== ownerCountRequest || !currentUser || currentUser.id !== uid || recoveringPassword) return;
      if (error || !Number.isSafeInteger(data) || data < 0) { clearOwnerCount(); return; }
      ownerCountValue.textContent = `Registered users: ${data}`;
      ownerCountPanel.hidden = false;
    } catch (_) {
      if (requestId === ownerCountRequest) clearOwnerCount();
    }
  }

  const tombstonesKey = (uid) => `milemarker-cloud-tombstones:${uid}`;
  const clearAtKey = (uid) => `milemarker-cloud-clear-at:${uid}`;
  const guestImportedKey = (uid) => `milemarker-guest-imported:${uid}`;
  function readArray(key) {
    try { const value = JSON.parse(localStorage.getItem(key) || '[]'); return Array.isArray(value) ? value : []; }
    catch (_) { return []; }
  }
  function localTombstones(uid) { return readArray(tombstonesKey(uid)).map(String); }
  function storeTombstones(uid, ids) { localStorage.setItem(tombstonesKey(uid), JSON.stringify([...new Set(ids.map(String))])); }
  function localClearAt(uid) { return Math.max(0, Number(localStorage.getItem(clearAtKey(uid))) || 0); }
  function asEntry(row) {
    return {
      id: String(row.id),
      date: String(row.drive_date).slice(0, 10),
      verifier: String(row.verifier || ''),
      dayMinutes: Math.max(0, Math.floor(Number(row.day_minutes) || 0)),
      nightMinutes: Math.max(0, Math.floor(Number(row.night_minutes) || 0)),
      notes: String(row.notes || '').slice(0, 120),
      createdAt: new Date(row.created_at).getTime() || Date.now()
    };
  }
  function asRow(entry, uid) {
    return {
      id: entry.id,
      user_id: uid,
      drive_date: entry.date,
      verifier: entry.verifier,
      day_minutes: entry.dayMinutes,
      night_minutes: entry.nightMinutes,
      notes: entry.notes || '',
      created_at: new Date(entry.createdAt || Date.now()).toISOString()
    };
  }
  function mergeEntries(localEntries, remoteEntries, deletedIds, clearAt) {
    const byId = new Map();
    const allowed = (entry) => !deletedIds.has(String(entry.id)) && !(clearAt && Number(entry.createdAt) <= clearAt);
    remoteEntries.filter(allowed).forEach((entry) => byId.set(String(entry.id), entry));
    localEntries.filter(allowed).forEach((entry) => byId.set(String(entry.id), entry));
    return [...byId.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.createdAt - b.createdAt);
  }
  function scheduleSync() {
    if (!currentUser || !cloudReady || pauseAutoSync) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => syncCloud().catch((error) => setStatus(`Saved on this device; cloud sync failed: ${errorText(error)}`, 'error')), 500);
  }
  function assertSameAccount(uid) {
    if (!currentUser || currentUser.id !== uid) throw new Error('Your account changed. Sign in again and retry sync.');
  }

  async function syncCloud() {
    if (!currentUser) { setStatus('Sign in to sync your driving log.'); return; }
    if (syncing) { syncRequested = true; return; }
    syncing = true;
    const uid = currentUser.id;
    setBusy(true);
    setStatus('Syncing your drive log…');
    try {
      const local = app.getCurrentState();
      const [entriesResult, preferenceResult, tombstoneResult, syncStateResult] = await Promise.all([
        client.from('drive_entries').select('id,drive_date,verifier,day_minutes,night_minutes,notes,created_at').eq('user_id', uid),
        client.from('drive_preferences').select('goal_hours,updated_at').eq('user_id', uid).maybeSingle(),
        client.from('drive_tombstones').select('entry_id').eq('user_id', uid),
        client.from('drive_sync_state').select('clear_all_at').eq('user_id', uid).maybeSingle()
      ]);
      for (const result of [entriesResult, preferenceResult, tombstoneResult, syncStateResult]) {
        if (result.error) throw result.error;
      }
      assertSameAccount(uid);

      const remoteRows = entriesResult.data || [];
      const remotePreference = preferenceResult.data || null;
      const serverTombstones = (tombstoneResult.data || []).map((row) => String(row.entry_id));
      const pendingTombstones = localTombstones(uid);
      const allTombstones = new Set([...serverTombstones, ...pendingTombstones]);
      const latestLocal = app.getCurrentState();
      localTombstones(uid).forEach((id) => allTombstones.add(id));
      let clearAt = Math.max(localClearAt(uid), syncStateResult.data && syncStateResult.data.clear_all_at ? new Date(syncStateResult.data.clear_all_at).getTime() || 0 : 0);

      if (clearAt > 0 && clearAt > (syncStateResult.data && syncStateResult.data.clear_all_at ? new Date(syncStateResult.data.clear_all_at).getTime() || 0 : 0)) {
        const { error } = await client.from('drive_sync_state').upsert({ user_id: uid, clear_all_at: new Date(clearAt).toISOString(), updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
        if (error) throw error;
      }
      let acknowledgedTombstones = new Set();
      remoteRows.forEach((row) => {
        const createdAt = new Date(row.created_at).getTime() || 0;
        if (clearAt && createdAt <= clearAt) allTombstones.add(String(row.id));
      });
      if (allTombstones.size) {
        const rows = [...allTombstones].map((id) => ({ user_id: uid, entry_id: id }));
        const { error: tombError } = await client.from('drive_tombstones').upsert(rows, { onConflict: 'user_id,entry_id' });
        if (tombError) throw tombError;
        const { error: deleteError } = await client.from('drive_entries').delete().eq('user_id', uid).in('id', [...allTombstones]);
        if (deleteError) throw deleteError;
        acknowledgedTombstones = new Set(allTombstones);
      }

      const localEntries = latestLocal.entries || local.entries || [];
      const remoteEntries = remoteRows.map(asEntry);
      const guest = app.getGuestState();
      let mergedEntries = mergeEntries(localEntries, remoteEntries, allTombstones, clearAt);
      let importedGuest = false;
      const guestImportState = localStorage.getItem(guestImportedKey(uid));
      const guestImportEligible = guest.entries.length && (
        guestImportState === 'pending' || (guestImportState !== 'yes' && localEntries.length === 0 && remoteEntries.length === 0)
      );
      if (guestImportEligible) {
        const importGuest = confirm(`Sync ${guest.entries.length} drive${guest.entries.length === 1 ? '' : 's'} currently saved in this browser to ${currentUser.email || 'this account'}? This sends the dates, initials, day/night minutes, and notes to your Supabase project.`);
        if (importGuest) {
          mergedEntries = mergeEntries(mergedEntries, guest.entries, allTombstones, clearAt);
          importedGuest = true;
          localStorage.setItem(guestImportedKey(uid), 'pending');
        }
      }

      const remoteGoalUpdatedAt = remotePreference && remotePreference.updated_at ? new Date(remotePreference.updated_at).getTime() || 0 : 0;
      const localGoalSource = importedGuest && (Number(guest.goalUpdatedAt) || 0) > (Number(latestLocal.goalUpdatedAt) || 0) ? guest : latestLocal;
      const localGoalUpdatedAt = Number(localGoalSource.goalUpdatedAt) || 0;
      const useRemoteGoal = Boolean(remotePreference) && remoteGoalUpdatedAt >= localGoalUpdatedAt;
      const mergedState = {
        version: 1,
        goalHours: useRemoteGoal ? (remotePreference.goal_hours === 62 ? 62 : 50) : (localGoalSource.goalHours === 62 ? 62 : 50),
        goalUpdatedAt: Math.max(localGoalUpdatedAt, remoteGoalUpdatedAt, Date.now()),
        entries: mergedEntries
      };
      assertSameAccount(uid);
      // Refresh immediately before applying so edits made while cloud writes
      // were in flight are not overwritten by this merge.
      const finalLocal = app.getCurrentState();
      clearAt = Math.max(clearAt, localClearAt(uid));
      localTombstones(uid).forEach((id) => allTombstones.add(id));
      mergedState.entries = mergeEntries([], remoteEntries, allTombstones, clearAt);
      if (importedGuest || localStorage.getItem(guestImportedKey(uid)) === 'pending') {
        mergedState.entries = mergeEntries(mergedState.entries, guest.entries, allTombstones, clearAt);
      }
      mergedState.entries = mergeEntries(finalLocal.entries || [], mergedState.entries, allTombstones, clearAt);
      const finalLocalGoalSource = importedGuest && (Number(guest.goalUpdatedAt) || 0) > (Number(finalLocal.goalUpdatedAt) || 0) ? guest : finalLocal;
      const finalLocalGoalUpdatedAt = Number(finalLocalGoalSource.goalUpdatedAt) || 0;
      const useFinalRemoteGoal = Boolean(remotePreference) && remoteGoalUpdatedAt >= finalLocalGoalUpdatedAt;
      mergedState.goalHours = useFinalRemoteGoal ? (remotePreference.goal_hours === 62 ? 62 : 50) : (finalLocalGoalSource.goalHours === 62 ? 62 : 50);
      mergedState.goalUpdatedAt = Math.max(finalLocalGoalUpdatedAt, remoteGoalUpdatedAt, Date.now());
      pauseAutoSync = true;
      app.setCurrentState(mergedState);
      pauseAutoSync = false;
      const revisionAfterApply = localChangeRevision;

      const rowsToSave = mergedState.entries.map((entry) => asRow(entry, uid));
      if (rowsToSave.length) {
        const { error } = await client.from('drive_entries').upsert(rowsToSave, { onConflict: 'id' });
        if (error) throw error;
      }
      const { error: preferenceSaveError } = await client.from('drive_preferences').upsert({ user_id: uid, goal_hours: mergedState.goalHours, updated_at: new Date(mergedState.goalUpdatedAt).toISOString() }, { onConflict: 'user_id' });
      if (preferenceSaveError) throw preferenceSaveError;
      assertSameAccount(uid);
      if (localChangeRevision === revisionAfterApply) {
        const unacknowledgedTombstones = localTombstones(uid).filter((id) => !acknowledgedTombstones.has(String(id)));
        if (unacknowledgedTombstones.length) {
          storeTombstones(uid, unacknowledgedTombstones);
          scheduleSync();
        } else {
          localStorage.removeItem(tombstonesKey(uid));
        }
        if (importedGuest) {
          localStorage.setItem(guestImportedKey(uid), 'yes');
          app.clearGuestState();
        }
      }
      if (currentUser && currentUser.id === uid) {
        syncPending = false;
        pendingSyncAccountId = null;
      }
      setStatus(`Synced just now · ${mergedState.entries.length} drive${mergedState.entries.length === 1 ? '' : 's'}`, 'success');
    } catch (error) {
      // Retry only on a later environment change; never start a timer loop offline.
      syncPending = true;
      pendingSyncAccountId = uid;
      throw error;
    } finally {
      pauseAutoSync = false;
      syncing = false;
      setBusy(false);
      if (syncRequested) {
        syncRequested = false;
        scheduleSync();
      }
    }
  }

  function retryPendingSync() {
    if (!currentUser || !cloudReady || syncing || !syncPending || pendingSyncAccountId !== currentUser.id) return;
    syncCloud().catch((error) => setStatus(`Saved on this device; cloud sync failed: ${errorText(error)}`, 'error'));
  }

  async function activateUser(nextUser, transitionId) {
    if (!nextUser || transitionId !== transitionCounter) return;
    currentUser = nextUser;
    activeAccountId = nextUser.id;
    cloudReady = true;
    app.activateAccount(nextUser.id);
    showSignedIn(nextUser.email);
    setStatus('Loading your cloud drive log…');
    loadOwnerCount();
    try {
      await syncCloud();
    } catch (error) {
      if (transitionId === transitionCounter && currentUser && currentUser.id === nextUser.id) {
        setStatus(`Cloud setup or connection issue: ${errorText(error)} Your local account copy is still saved.`, 'error');
      }
    }
  }
  function handleSession(nextUser) {
    if (recoveringPassword) { currentUser = nextUser; return; }
    const nextId = nextUser ? nextUser.id : null;
    if (nextId === activeAccountId) { currentUser = nextUser; return; }
    const transitionId = ++transitionCounter;
    currentUser = nextUser;
    clearOwnerCount();
    cloudReady = false;
    if (!nextUser) {
      activeAccountId = null;
      syncPending = false;
      pendingSyncAccountId = null;
      app.switchToGuest();
      showSignedOut();
      $('auth-password').value = '';
      setStatus('Signed out · this device only');
      return;
    }
    activeAccountId = nextUser.id;
    syncPending = false;
    pendingSyncAccountId = null;
    activateUser(nextUser, transitionId);
  }
  function setRecoveryMode(enabled) {
    const emailInput = $('auth-email');
    const passwordInput = $('auth-password');
    const passwordLabel = $('auth-password-label');
    const title = $('cloud-title');
    const intro = $('cloud-intro');
    emailInput.required = !enabled;
    if (emailInput.parentElement) emailInput.parentElement.hidden = enabled;
    passwordInput.required = true;
    emailInput.autocomplete = enabled ? 'username' : 'email';
    passwordInput.autocomplete = enabled ? 'new-password' : 'current-password';
    passwordInput.placeholder = enabled ? 'Choose a new password' : 'Your password';
    if (passwordLabel) passwordLabel.textContent = enabled ? 'New password' : 'Password';
    if (title) title.textContent = enabled ? 'Set a new password' : 'Log in or create an account';
    if (intro) intro.textContent = enabled ? 'Choose a new password for your Milemarker account.' : 'Use an email account to keep your drive log available on your phone and computer. Your log stays on this device unless you sign in.';
  }
  function enterRecoveryMode(user) {
    if (!user || !user.id) return;
    ++transitionCounter;
    recoveringPassword = true;
    recoveryReady = true;
    recoveryAccountId = user.id;
    cloudReady = false;
    currentUser = user;
    clearOwnerCount();
    rememberRecoveryUser(user.id);
    setRecoveryMode(true);
    authForm.hidden = false;
    accountPanel.hidden = true;
    signInButton.hidden = false;
    signInButton.disabled = false;
    signInButton.textContent = 'Save new password';
    createButton.hidden = true;
    resetButton.hidden = true;
    setStatus('Enter a new password, then save it.');
    cleanRecoveryUrl(true);
    showAccountSection();
  }
  function showInvalidRecoveryLink() {
    if (!recoveringPassword || recoveryReady) return;
    ++transitionCounter;
    recoveringPassword = false;
    recoveryAccountId = null;
    currentUser = null;
    activeAccountId = null;
    cloudReady = false;
    clearOwnerCount();
    rememberRecoveryUser(null);
    setRecoveryMode(false);
    showSignedOut();
    setBusy(false);
    setStatus('This link is invalid or expired. Enter your email and request a new reset link.', 'error');
    cleanRecoveryUrl(false);
    showAccountSection();
  }

  signInButton.addEventListener('click', async () => {
    if (recoveringPassword) {
      if (!recoveryReady) { setStatus('Checking your reset link. Please wait.'); return; }
      if (!currentUser || currentUser.id !== recoveryAccountId) {
        recoveryReady = false;
        showInvalidRecoveryLink();
        return;
      }
      const password = $('auth-password').value;
      if (!password) { setStatus('Enter your new password.', 'error'); return; }
      setBusy(true);
      try {
        const { data, error } = await client.auth.updateUser({ password });
        if (error) throw error;
        recoveringPassword = false;
        recoveryReady = false;
        recoveryAccountId = null;
        rememberRecoveryUser(null);
        const recoveredUser = data.user || currentUser;
        activeAccountId = null;
        currentUser = null;
        setRecoveryMode(false);
        showSignedOut();
        $('auth-password').value = '';
        cleanRecoveryUrl(false);
        setStatus('Password updated. Signing in and syncing…', 'success');
        handleSession(recoveredUser);
        showAccountSection();
      } catch (error) { setStatus(errorText(error), 'error'); }
      finally { setBusy(false); }
      return;
    }
    if (!validCredentials()) return;
    setBusy(true);
    const { email, password } = credentials();
    try {
      const { error } = await client.auth.signInWithPassword({ email, password });
      if (error) throw error;
      $('auth-password').value = '';
      setStatus('Signed in · syncing your drive log…');
    } catch (error) { setStatus(errorText(error), 'error'); }
    finally { setBusy(false); }
  });

  createButton.addEventListener('click', async () => {
    if (!validCredentials()) return;
    setBusy(true);
    const { email, password } = credentials();
    try {
      const { data, error } = await client.auth.signUp({ email, password, options: { emailRedirectTo: authRedirectUrl() } });
      if (error) throw error;
      $('auth-password').value = '';
      if (data.session) setStatus('Account created · syncing your drive log…', 'success');
      else setStatus('Check your email for the confirmation link, then return here and sign in.', 'success');
    } catch (error) { setStatus(errorText(error), 'error'); }
    finally { setBusy(false); }
  });

  resetButton.addEventListener('click', async () => {
    const email = $('auth-email').value.trim();
    if (!email) { setStatus('Enter your email first so we can send a reset link.', 'error'); return; }
    setBusy(true);
    try {
      const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: recoveryRedirectUrl() });
      if (error) throw error;
      setStatus('If that address has an account, a password-reset link is on its way.', 'success');
    } catch (error) { setStatus(errorText(error), 'error'); }
    finally { setBusy(false); }
  });

  syncButton.addEventListener('click', () => syncCloud().catch((error) => setStatus(`Saved on this device; cloud sync failed: ${errorText(error)}`, 'error')));
  if (ownerCountRefresh) ownerCountRefresh.addEventListener('click', loadOwnerCount);
  signOutButton.addEventListener('click', async () => {
    setBusy(true);
    clearOwnerCount();
    try {
      const { error } = await client.auth.signOut();
      if (error) throw error;
      setStatus('Signed out · this device only');
    } catch (error) { setStatus(errorText(error), 'error'); }
    finally { setBusy(false); }
  });

  authForm.addEventListener('submit', (event) => {
    event.preventDefault();
    signInButton.click();
  });

  window.addEventListener('milemarker:deleted', (event) => {
    if (!currentUser || !event.detail || !event.detail.id) return;
    storeTombstones(currentUser.id, [...localTombstones(currentUser.id), event.detail.id]);
  });
  window.addEventListener('milemarker:localchange', () => {
    localChangeRevision += 1;
    scheduleSync();
  });
  window.addEventListener('online', retryPendingSync);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') retryPendingSync();
  });

  if (recoveringPassword) {
    setRecoveryMode(true);
    authForm.hidden = false;
    accountPanel.hidden = true;
    signInButton.textContent = 'Save new password';
    signInButton.disabled = true;
    createButton.hidden = true;
    resetButton.hidden = true;
    setStatus('Checking your password-reset link…');
    showAccountSection();
  }
  client.auth.onAuthStateChange((event, session) => {
    const nextUser = session && session.user ? session.user : null;
    if (event === 'PASSWORD_RECOVERY') {
      enterRecoveryMode(nextUser);
      return;
    }
    if (recoveringPassword) {
      if (recoveryReady && (!nextUser || nextUser.id !== recoveryAccountId)) {
        recoveryReady = false;
        showInvalidRecoveryLink();
      } else currentUser = nextUser;
      return;
    }
    setTimeout(() => handleSession(nextUser), 0);
  });
  client.auth.getSession().then(({ data, error }) => {
    if (recoveringPassword) {
      const user = data && data.session && data.session.user;
      if (error || resetLinkError) showInvalidRecoveryLink();
      else if (!recoveryReady && user && recoveryUserId() === user.id) enterRecoveryMode(user);
      else if (!recoveryReady) setTimeout(showInvalidRecoveryLink, 3000);
      return;
    }
    if (error) setStatus(`Could not restore your sign-in: ${errorText(error)}`, 'error');
    else handleSession(data.session && data.session.user ? data.session.user : null);
  });
})();
