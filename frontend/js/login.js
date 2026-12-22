// Sign in page: email/password + Sign in with Google (OAuth 2.0 / OIDC via
// Google Identity Services). The Google ID token is verified server side.
(function () {
  const API = window.LP_CONFIG.API_BASE;
  const form = document.getElementById('loginForm');
  const errEl = document.getElementById('err');
  const btn = document.getElementById('submitBtn');

  if (localStorage.getItem('lp_token')) window.location.href = '/dashboard.html';

  function done(data) {
    localStorage.setItem('lp_token', data.token);
    localStorage.setItem('lp_user', JSON.stringify(data.user));
    window.location.href = '/dashboard.html';
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.textContent = '';
    btn.disabled = true;
    btn.textContent = 'Signing in…';
    try {
      const res = await fetch(`${API}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: document.getElementById('email').value, password: document.getElementById('password').value }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Login failed');
      done(data);
    } catch (err) {
      errEl.textContent = err.message;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Sign in';
    }
  });

  async function onGoogle(resp) {
    errEl.textContent = '';
    try {
      const res = await fetch(`${API}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ credential: resp.credential }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Google sign in failed');
      done(data);
    } catch (err) {
      errEl.textContent = err.message;
    }
  }

  fetch(`${API}/api/auth/google/config`)
    .then((r) => (r.ok ? r.json() : {}))
    .then(({ clientId }) => {
      if (!clientId) return;
      const init = () => {
        if (!window.google?.accounts?.id) return setTimeout(init, 150);
        google.accounts.id.initialize({ client_id: clientId, callback: onGoogle, ux_mode: 'popup' });
        google.accounts.id.renderButton(document.getElementById('googleBtn'), { theme: 'filled_black', size: 'large', width: 316, text: 'signin_with' });
        document.getElementById('googleWrap').hidden = false;
      };
      init();
    })
    .catch(() => {});
})();
