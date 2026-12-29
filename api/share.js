// 笔记本 · 只读链接
// POST /api/share  body { code, action: 'status' | 'create' | 'revoke' }  -> 查询 / 生成 / 停用只读链接
// GET  /api/share?t=TOKEN[&nb=korean&page=1]                              -> 只读查看笔记
//
// 这个文件对笔记数据只有 GET，绝不写入 korean-note:sync:*。
// 它只会写自己的两种 key：share:<token> 和 share-of:<同步码>。链接里不含同步码。

const crypto = require('crypto');

const KV_URL = process.env.KV_REST_API_URL;
const KV_TOKEN = process.env.KV_REST_API_TOKEN;

const PAGE_SIZE = 100;
const NAMES = { korean: '韩语笔记本', thai: '泰语笔记本', cantonese: '粤语笔记本' };
const TYPE_NAMES = { word: '单词', sentence: '句子', grammar: '语法' };

const noteKey = (code) => 'korean-note:sync:' + code;
const tokenKey = (token) => 'korean-note:share:' + token;
const ownerKey = (code) => 'korean-note:share-of:' + code;

async function kv(cmd) {
  const r = await fetch(KV_URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + KV_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  const j = await r.json();
  if (!r.ok || j.error) throw new Error('KV 出错');
  return j.result;
}

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const oneLine = (s) => String(s == null ? '' : s).replace(/\s*\n\s*/g, ' / ').trim();
const day = (ms) => (ms ? new Date(Number(ms) + 8 * 3600000).toISOString().slice(0, 10) : '');

function page(res, status, title, body) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.status(status).send(
    '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer"><title>' + esc(title) + '</title></head><body>' +
    '<h1>' + esc(title) + '</h1>' + body + '</body></html>');
}

async function view(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  const token = String((req.query && req.query.t) || '');
  const code = /^[A-Za-z0-9_-]{24}$/.test(token) ? await kv(['GET', tokenKey(token)]) : null;
  if (!code) return page(res, 404, '链接无效或已停用', '<p>请在笔记本的「云同步」窗口里重新生成。</p>');

  const raw = await kv(['GET', noteKey(code)]);
  const data = raw ? JSON.parse(raw) : null;
  const books = (data && data.notebooks) || {};
  const notesOf = (id) => (books[id] && Array.isArray(books[id].notes) ? books[id].notes : []);
  const base = 'https://' + req.headers.host + '/api/share?t=' + token;
  const nb = String((req.query && req.query.nb) || '');

  if (!NAMES[nb]) {
    const items = Object.keys(NAMES).map((id) => {
      const notes = notesOf(id);
      const counts = Object.keys(TYPE_NAMES).map((t) => TYPE_NAMES[t] + ' ' + notes.filter((n) => n.type === t).length).join('，');
      const pages = Math.ceil(notes.length / PAGE_SIZE);
      let links = '';
      for (let p = 1; p <= pages; p++) {
        const u = esc(base + '&nb=' + id + '&page=' + p);
        links += '<br><a href="' + u + '">' + u + '</a>';
      }
      return '<li>' + NAMES[id] + '：共 ' + notes.length + ' 条（' + counts + '）' + links + '</li>';
    });
    const at = data && data.updatedAt ? new Date(data.updatedAt + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ') : '未知';
    return page(res, 200, '美人鱼笔记本（只读）', '<p>云端最后更新：' + at + '（新加坡时间）</p><ul>' + items.join('') + '</ul>');
  }

  const all = notesOf(nb).slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const pages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
  const p = Math.min(pages, Math.max(1, parseInt(req.query.page, 10) || 1));
  const start = (p - 1) * PAGE_SIZE;
  const rows = all.slice(start, start + PAGE_SIZE).map((n) => {
    const parts = ['[' + (TYPE_NAMES[n.type] || '其他') + ']' + (n.starred ? '★' : ''), oneLine(n.korean)];
    if (n.jyutping) parts.push('粤拼：' + oneLine(n.jyutping));
    if (n.meaning) parts.push('意思：' + oneLine(n.meaning));
    if (n.example) parts.push('例句：' + oneLine(n.example));
    if (n.note) parts.push('备注：' + oneLine(n.note));
    if (n.createdAt) parts.push(day(n.createdAt));
    return '<li>' + parts.map(esc).join(' | ') + '</li>';
  });
  return page(res, 200, NAMES[nb] + '（只读）',
    '<p>共 ' + all.length + ' 条，第 ' + p + ' / ' + pages + ' 页，最新的在最前</p><ol start="' + (start + 1) + '">' + rows.join('') + '</ol>');
}

async function manage(req, res) {
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
  const code = String((body && body.code) || '').trim();
  const action = body && body.action;
  if (code.length < 3 || code.length > 64) return res.status(400).json({ ok: false, error: '同步码无效' });

  const current = await kv(['GET', ownerKey(code)]);
  if (action === 'status') return res.status(200).json({ ok: true, token: current || null });
  if (action === 'revoke') {
    if (current) await kv(['DEL', tokenKey(current), ownerKey(code)]);
    return res.status(200).json({ ok: true, token: null });
  }
  if (action === 'create') {
    if (current) return res.status(200).json({ ok: true, token: current });
    if (!(await kv(['EXISTS', noteKey(code)]))) return res.status(404).json({ ok: false, error: '云端还没有笔记，请先同步一次' });
    const token = crypto.randomBytes(18).toString('base64url');
    await kv(['SET', tokenKey(token), code]);
    if ((await kv(['SET', ownerKey(code), token, 'NX'])) !== 'OK') {
      // 另一台设备刚好同时生成了：用它的，丢掉这一个
      await kv(['DEL', tokenKey(token)]);
      return res.status(200).json({ ok: true, token: await kv(['GET', ownerKey(code)]) });
    }
    return res.status(200).json({ ok: true, token });
  }
  return res.status(400).json({ ok: false, error: '不支持的操作' });
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!KV_URL || !KV_TOKEN) return res.status(500).json({ ok: false, error: 'KV 数据库未配置' });
  try {
    if (req.method === 'GET') return await view(req, res);
    if (req.method === 'POST') return await manage(req, res);
    return res.status(405).json({ ok: false, error: '不支持的请求方法' });
  } catch (e) {
    return res.status(500).json({ ok: false, error: '读取失败，请稍后再试' });
  }
};
