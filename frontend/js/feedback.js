(function () {
  const API = window.LP_CONFIG.API_BASE;
  const token = new URLSearchParams(location.search).get('t') || '';
  const stars = document.getElementById('stars');
  const msg = document.getElementById('msg');
  const send = document.getElementById('send');
  let rating = 0;
  for (let i = 1; i <= 5; i++) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = '★';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-label', `${i} star${i > 1 ? 's' : ''}`);
    b.onclick = () => {
      rating = i;
      [...stars.children].forEach((c, j) => {
        c.classList.toggle('on', j < i);
        c.setAttribute('aria-checked', String(j + 1 === i));
      });
    };
    stars.appendChild(b);
  }
  fetch(`${API}/api/public/feedback/${encodeURIComponent(token)}`)
    .then((r) => (r.ok ? r.json() : Promise.reject()))
    .then((d) => (document.getElementById('title').textContent = `How was your visit to ${d.business.name}?`))
    .catch(() => {
      document.getElementById('card').innerHTML = '<h1>Link not found</h1><p>This feedback link is not valid. Please ask the business for a new one.</p>';
    });
  send.onclick = async () => {
    const text = document.getElementById('text').value.trim();
    if (!rating) return (msg.textContent = 'Please pick a star rating.');
    if (text.length < 3) return (msg.textContent = 'Please write a few words.');
    send.disabled = true;
    try {
      const res = await fetch(`${API}/api/public/feedback/${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rating, text, website: document.getElementById('website').value }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || 'Could not send, please try again.');
      document.getElementById('card').innerHTML = '<h1>Thank you!</h1><p>The owner will read your feedback. We appreciate you taking the time.</p>';
    } catch (e) {
      msg.textContent = e.message;
      send.disabled = false;
    }
  };
})();
