// LOCALPulse AI panels (no build step, plain React.createElement).
// Exposes window.LPPanels = { AskModal, InsightsModal, OpsModal }.
(() => {
  const { useState, useEffect, useCallback } = React;
  const h = React.createElement;
  const API = window.LP_CONFIG.API_BASE;

  async function apiFetch(path, opts = {}) {
    const token = localStorage.getItem('lp_token');
    const headers = { Authorization: `Bearer ${token}`, ...(opts.raw ? {} : { 'Content-Type': 'application/json' }), ...(opts.headers || {}) };
    const res = await fetch(`${API}${path}`, { ...opts, headers });
    if (res.status === 401) {
      localStorage.removeItem('lp_token');
      window.location.href = '/login.html';
      throw new Error('Session expired');
    }
    const data = (res.headers.get('content-type') || '').includes('application/json') ? await res.json() : null;
    if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
    return data;
  }

  const fmtDate = (d) => (d ? new Date(d).toLocaleDateString() : '');
  const Badge = ({ kind, children }) => h('span', { className: `badge ${kind || ''}` }, children);
  const Modal = ({ title, onClose, wide, children }) =>
    h('div', { className: 'modal-backdrop', onClick: onClose },
      h('div', { className: `modal ${wide ? 'wide' : ''}`, onClick: (e) => e.stopPropagation() },
        h('div', { className: 'modal-head' }, h('h2', null, title), h('button', { className: 'x', onClick: onClose, 'aria-label': 'Close' }, '×')),
        children));

  // ---------- Ask (RAG chatbot with citations) ----------
  function Answer({ data }) {
    const [open, setOpen] = useState(null);
    const byRef = Object.fromEntries((data.citations || []).map((c) => [c.ref, c]));
    return h('div', { className: 'answer' },
      h('div', { className: 'answer-summary' }, data.summary),
      h('ul', null, (data.claims || []).map((c, i) =>
        h('li', { key: i }, c.claim, ' ', c.citations.map((r) => h('button', { key: r, className: 'cite', onClick: () => setOpen(open === r ? null : r), title: 'Show review' }, r))))),
      open && byRef[open] && h('div', { className: 'cite-card' },
        h('div', { className: 'muted' }, `${open} · ${byRef[open].source} · ★${byRef[open].rating ?? '?'} · ${fmtDate(byRef[open].date)}`),
        h('div', null, `“${byRef[open].snippet}”`)),
      h('div', { className: 'answer-meta' },
        data.meta?.window && Badge({ children: data.meta.window }),
        Badge({ children: `${data.meta?.matching ?? 0} matching reviews` }),
        data.meta?.hyde && Badge({ children: 'HyDE' }),
        data.cache?.hit && Badge({ kind: 'ok', children: 'cached' }),
        Badge({ children: data.meta?.method === 'llm' ? data.meta.model : 'extractive (no AI key)' }),
        (data.dropped || []).length > 0 && Badge({ kind: 'warn', children: `${data.dropped.length} unsupported claim(s) removed` })));
  }

  const SUGGESTIONS = ['Why are customers angry this month?', 'What do people love about us?', 'Any complaints about wait times?', 'What should I fix first?'];

  function AskModal({ business, onClose }) {
    const [items, setItems] = useState([]);
    const [q, setQ] = useState('');
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    const ask = async (question) => {
      if (!question.trim()) return;
      setBusy(true);
      setErr('');
      try {
        const data = await apiFetch(`/api/businesses/${business.id}/ask`, { method: 'POST', body: JSON.stringify({ question }) });
        setItems((p) => [...p, { q: question, data }]);
        setQ('');
      } catch (e) {
        setErr(e.message);
      } finally {
        setBusy(false);
      }
    };
    return h(Modal, { title: `Ask about ${business.name}`, onClose, wide: true },
      h('div', { className: 'chat-log tall' },
        items.length === 0 && h('div', { className: 'muted' }, 'Ask anything about your reviews. Every answer links to the reviews it used.'),
        items.map((it, i) => h(React.Fragment, { key: i }, h('div', { className: 'chat-msg user' }, it.q), h('div', { className: 'chat-msg assistant' }, h(Answer, { data: it.data }))))),
      h('div', { className: 'chips' }, SUGGESTIONS.map((s) => h('button', { key: s, className: 'chip', onClick: () => ask(s), disabled: busy }, s))),
      h('form', { onSubmit: (e) => { e.preventDefault(); ask(q); } },
        h('textarea', { rows: 2, value: q, placeholder: 'e.g. What are people saying about the new menu?', onChange: (e) => setQ(e.target.value) }),
        err && h('div', { className: 'err' }, err),
        h('div', { className: 'modal-actions' }, h('button', { type: 'submit', className: 'btn', disabled: busy }, busy ? 'Thinking…' : 'Ask'))));
  }

  // ---------- Insights: reviews, agent drafts (approval), tasks, feedback link ----------
  function Reviews({ business }) {
    const [data, setData] = useState(null);
    const [filter, setFilter] = useState('');
    const [msg, setMsg] = useState('');
    const load = useCallback(() => apiFetch(`/api/businesses/${business.id}/reviews${filter ? `?sentiment=${filter}` : ''}`).then(setData).catch((e) => setMsg(e.message)), [business.id, filter]);
    useEffect(() => { load(); }, [load]);
    const sync = async () => {
      setMsg('Syncing Google reviews…');
      try {
        const r = await apiFetch(`/api/businesses/${business.id}/reviews/sync`, { method: 'POST' });
        setMsg(`Added ${r.inserted} new review(s). ${r.piiRedacted} personal detail(s) redacted, ${r.suspicious} suspicious.`);
        load();
      } catch (e) { setMsg(e.message); }
    };
    const upload = async (file) => {
      if (!file) return;
      setMsg('Importing…');
      try {
        const r = await apiFetch(`/api/businesses/${business.id}/reviews/import`, { method: 'POST', raw: true, headers: { 'Content-Type': 'text/csv' }, body: await file.text() });
        setMsg(`Imported ${r.inserted} of ${r.received}. ${r.piiRedacted} personal detail(s) redacted, ${r.suspicious} suspicious.`);
        load();
      } catch (e) { setMsg(e.message); }
    };
    const l30 = data?.last30 || {};
    return h('div', null,
      h('div', { className: 'row' },
        h('div', { className: 'kpis' },
          h('div', null, h('b', null, l30.negative || 0), h('span', null, 'negative (30d)')),
          h('div', null, h('b', null, l30.neutral || 0), h('span', null, 'neutral (30d)')),
          h('div', null, h('b', null, l30.positive || 0), h('span', null, 'positive (30d)'))),
        h('div', { className: 'row-actions' },
          h('select', { value: filter, onChange: (e) => setFilter(e.target.value) }, ['', 'negative', 'neutral', 'positive'].map((s) => h('option', { key: s, value: s }, s || 'all sentiment'))),
          h('button', { className: 'btn secondary', onClick: sync }, 'Sync Google'),
          h('label', { className: 'btn secondary file' }, 'Import CSV', h('input', { type: 'file', accept: '.csv,text/csv', onChange: (e) => upload(e.target.files[0]) })))),
      msg && h('div', { className: 'muted small' }, msg),
      h('div', { className: 'list' }, (data?.reviews || []).map((r) =>
        h('div', { key: r.id, className: 'item' },
          h('div', { className: 'item-head' },
            Badge({ kind: r.sentiment === 'negative' ? 'bad' : r.sentiment === 'positive' ? 'ok' : '', children: r.sentiment || '?' }),
            h('span', { className: 'muted small' }, `★${r.rating ?? '?'} · ${r.source} · ${fmtDate(r.review_time)}`),
            (r.topics || []).map((t) => h('span', { key: t, className: 'tag' }, t.replace('_', ' '))),
            r.injection_score >= 0.5 && Badge({ kind: 'warn', children: 'suspicious' }),
            r.draft_status && Badge({ children: `draft: ${r.draft_status}` })),
          h('div', null, r.text)))),
      data && data.reviews.length === 0 && h('div', { className: 'muted' }, 'No reviews yet. Click Sync Google (after Refresh live data), import a CSV, or share your feedback link.'));
  }

  function Drafts({ business }) {
    const [drafts, setDrafts] = useState([]);
    const [edits, setEdits] = useState({});
    const [msg, setMsg] = useState('');
    const [running, setRunning] = useState(false);
    const load = useCallback(() => apiFetch(`/api/businesses/${business.id}/drafts`).then((d) => setDrafts(d.drafts)).catch((e) => setMsg(e.message)), [business.id]);
    useEffect(() => { load(); }, [load]);
    const run = async () => {
      setRunning(true);
      setMsg('Agent is triaging recent reviews…');
      try {
        const r = await apiFetch(`/api/businesses/${business.id}/agent/run`, { method: 'POST', body: '{}' });
        const denied = r.trace.filter((t) => t.denied).length;
        setMsg(`${r.summary} (${r.state.toolCalls} tool calls, ${r.state.writes} saved${denied ? `, ${denied} blocked by policy` : ''})`);
        load();
      } catch (e) { setMsg(e.message); } finally { setRunning(false); }
    };
    const act = async (d, action) => {
      try {
        await apiFetch(`/api/businesses/${business.id}/drafts/${d.id}/${action}`, { method: 'POST', body: JSON.stringify(action === 'approve' && edits[d.id] !== undefined ? { draft: edits[d.id] } : {}) });
        if (action === 'approve') navigator.clipboard?.writeText(edits[d.id] ?? d.draft).catch(() => {});
        load();
      } catch (e) { setMsg(e.message); }
    };
    return h('div', null,
      h('div', { className: 'row' },
        h('div', { className: 'muted small' }, 'The agent drafts replies and flags problems. Nothing is posted until you approve. Approving copies the reply so you can paste it on Google.'),
        h('button', { className: 'btn', onClick: run, disabled: running }, running ? 'Running…' : 'Run review agent')),
      msg && h('div', { className: 'muted small' }, msg),
      h('div', { className: 'list' }, drafts.map((d) =>
        h('div', { key: d.id, className: 'item' },
          h('div', { className: 'item-head' }, Badge({ kind: d.status === 'pending' ? 'warn' : d.status === 'rejected' ? 'bad' : 'ok', children: d.status }), h('span', { className: 'muted small' }, `★${d.rating ?? '?'} · ${d.source}`)),
          h('div', { className: 'quote' }, d.review_text),
          d.status === 'pending'
            ? h('textarea', { rows: 4, value: edits[d.id] ?? d.draft, onChange: (e) => setEdits({ ...edits, [d.id]: e.target.value }) })
            : h('div', { className: 'reply' }, d.draft),
          h('div', { className: 'card-actions' },
            d.status === 'pending' && h('button', { className: 'btn', onClick: () => act(d, 'approve') }, 'Approve & copy'),
            d.status === 'pending' && h('button', { className: 'btn secondary', onClick: () => act(d, 'reject') }, 'Reject'),
            d.status === 'approved' && h('button', { className: 'btn secondary', onClick: () => act(d, 'posted') }, 'Mark as posted'))))),
      drafts.length === 0 && h('div', { className: 'muted' }, 'No drafts yet. Run the review agent.'));
  }

  function Tasks({ business }) {
    const [tasks, setTasks] = useState([]);
    const load = useCallback(() => apiFetch(`/api/businesses/${business.id}/tasks`).then((d) => setTasks(d.tasks)), [business.id]);
    useEffect(() => { load(); }, [load]);
    const set = (t, status) => apiFetch(`/api/businesses/${business.id}/tasks/${t.id}`, { method: 'PATCH', body: JSON.stringify({ status }) }).then(load);
    return h('div', { className: 'list' },
      tasks.map((t) => h('div', { key: t.id, className: `item ${t.status !== 'open' ? 'dim' : ''}` },
        h('div', { className: 'item-head' }, Badge({ kind: t.kind === 'flag' ? 'warn' : '', children: t.kind }), Badge({ kind: t.priority === 'high' ? 'bad' : '', children: t.priority }), h('b', null, t.title)),
        t.detail && h('div', { className: 'muted small' }, t.detail),
        t.status === 'open'
          ? h('div', { className: 'card-actions' }, h('button', { className: 'btn secondary', onClick: () => set(t, 'done') }, 'Done'), h('button', { className: 'btn secondary', onClick: () => set(t, 'dismissed') }, 'Dismiss'))
          : h('div', { className: 'muted small' }, t.status))),
      tasks.length === 0 && h('div', { className: 'muted' }, 'No tasks yet.'));
  }

  function FeedbackLink({ business }) {
    const [url, setUrl] = useState('');
    useEffect(() => { apiFetch(`/api/businesses/${business.id}/feedback-link`).then((d) => setUrl(d.url)); }, [business.id]);
    if (!url) return h('div', { className: 'muted' }, 'Loading…');
    return h('div', { className: 'feedback-link' },
      h('p', { className: 'muted' }, 'Print this QR code on tables, receipts or the counter. Customers leave private feedback that flows into your insights.'),
      h('img', { alt: 'Feedback QR code', width: 180, height: 180, src: `https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(url)}` }),
      h('div', { className: 'row' }, h('code', null, url), h('button', { className: 'btn secondary', onClick: () => navigator.clipboard?.writeText(url) }, 'Copy link')));
  }

  function InsightsModal({ business, onClose }) {
    const [tab, setTab] = useState('reviews');
    const tabs = { reviews: 'Reviews', drafts: 'Reply drafts', tasks: 'Tasks & flags', feedback: 'Feedback QR' };
    return h(Modal, { title: `Insights · ${business.name}`, onClose, wide: true },
      h('div', { className: 'tabs' }, Object.entries(tabs).map(([k, v]) => h('button', { key: k, className: tab === k ? 'on' : '', onClick: () => setTab(k) }, v))),
      tab === 'reviews' && h(Reviews, { business }),
      tab === 'drafts' && h(Drafts, { business }),
      tab === 'tasks' && h(Tasks, { business }),
      tab === 'feedback' && h(FeedbackLink, { business }));
  }

  // ---------- Ops: cost per tenant, cache, audit, leads ----------
  function OpsModal({ isAdmin, onClose }) {
    const [u, setU] = useState(null);
    const [leads, setLeads] = useState(null);
    const [err, setErr] = useState('');
    useEffect(() => {
      apiFetch('/api/ops/usage?days=30').then(setU).catch((e) => setErr(e.message));
      if (isAdmin) apiFetch('/api/ops/leads').then((d) => setLeads(d.leads)).catch(() => {});
    }, [isAdmin]);
    const money = (x) => `$${Number(x || 0).toFixed(4)}`;
    return h(Modal, { title: 'AI usage & cost (30 days)', onClose, wide: true },
      err && h('div', { className: 'err' }, err),
      u && h('table', { className: 'tbl' },
        h('thead', null, h('tr', null, ['Business', 'AI calls', 'Tokens', 'Cost', 'Answer cache hit', 'p95 latency', 'Blocked'].map((c) => h('th', { key: c }, c)))),
        h('tbody', null, u.perTenant.map((t) => h('tr', { key: t.business_id }, h('td', null, t.name), h('td', null, t.calls), h('td', null, t.tokens), h('td', null, money(t.cost_usd)), h('td', null, `${Math.round(t.answer_cache_hit_rate * 100)}%`), h('td', null, `${t.p95_latency_ms} ms`), h('td', null, t.blocked))))),
      u && h('table', { className: 'tbl' },
        h('thead', null, h('tr', null, ['Purpose', 'Model', 'Calls', 'Cost'].map((c) => h('th', { key: c }, c)))),
        h('tbody', null, u.byModel.map((m, i) => h('tr', { key: i }, h('td', null, m.purpose), h('td', null, m.model), h('td', null, m.calls), h('td', null, money(m.cost_usd)))))),
      isAdmin && leads && h(React.Fragment, null,
        h('h3', { style: { marginTop: 18 } }, `Early access leads (${leads.length})`),
        h('table', { className: 'tbl' },
          h('thead', null, h('tr', null, ['Date', 'Name', 'Business', 'Email', 'City', 'Note'].map((c) => h('th', { key: c }, c)))),
          h('tbody', null, leads.map((l) => h('tr', { key: l.id }, h('td', null, fmtDate(l.created_at)), h('td', null, l.name), h('td', null, l.business_name), h('td', null, l.email), h('td', null, l.city), h('td', null, l.note)))))));
  }

  window.LPPanels = { AskModal, InsightsModal, OpsModal };
})();
