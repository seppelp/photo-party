import { api } from '/shared/common.js';
document.getElementById('f').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    await api('/api/admin/login', { method: 'POST', json: { user: f.get('user'), password: f.get('password') } });
    location.href = '/';
  } catch (err) { document.getElementById('e').textContent = err.message; }
});
