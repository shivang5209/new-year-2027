import {initializeApp} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  GoogleAuthProvider, initializeAuth, inMemoryPersistence,
  browserPopupRedirectResolver, signInWithPopup, signOut
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';

export function mountGoogleButton(container, config, label, onCredential, onError) {
  const auth = initializeAuth(initializeApp(config), {
    persistence: inMemoryPersistence,
    popupRedirectResolver: browserPopupRedirectResolver
  });
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary';
  button.textContent = label;
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({prompt: 'select_account'});
      const result = await signInWithPopup(auth, provider);
      const credential = await result.user.getIdToken();
      await onCredential({credential});
    } catch (error) {
      if (error.code !== 'auth/popup-closed-by-user') {
        onError('Google sign-in could not complete. Allow the sign-in popup and try again.');
      }
    } finally {
      await signOut(auth).catch(() => {});
      button.disabled = false;
    }
  });
  container.replaceChildren(button);
}
