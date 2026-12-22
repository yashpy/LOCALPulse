(function () {
  const form = document.getElementById('leadForm');
  const msg = document.getElementById('leadMsg');
  const btn = document.getElementById('leadBtn');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    msg.className = '';
    msg.textContent = '';
    const body = Object.fromEntries(new FormData(form).entries());
    if (!body.name || !body.businessName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email || '')) {
      msg.className = 'bad';
      msg.textContent = 'Please add your name, business name and a valid email.';
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Sending…';
    try {
      const res = await fetch(`${window.LP_CONFIG.API_BASE}/api/public/leads`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
      form.reset();
      msg.className = 'ok';
      msg.textContent = "Thanks! You're on the list. We'll email you within 2 business days.";
    } catch (err) {
      msg.className = 'bad';
      msg.textContent = err.message;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Request my spot';
    }
  });
})();
