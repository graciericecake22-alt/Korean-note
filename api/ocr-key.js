// 笔记本 · 识别 key 共享
// POST /api/ocr-key  body { code, action: 'get' | 'set' | 'remove', key? }
//
// 在一台设备上填一次识别 key，用同一个同步码的其他设备就能自动取到。
// 这个文件只读写 korean-note:ocr-key:<同步码>；对笔记只检查是否存在，绝不读取或写入内容。
// key 单独存放，不在笔记数据里，所以不会进入备份文件或只读链接。

const KV_URL = process.env.KV_REST_API_URL;
const KV_TOKEN = process.env.KV_REST_API_TOKEN;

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

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: '不支持的请求方法' });
  if (!KV_URL || !KV_TOKEN) return res.status(500).json({ ok: false, error: 'KV 数据库未配置' });
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
  const code = String((body && body.code) || '').trim();
  if (code.length < 3 || code.length > 64) return res.status(400).json({ ok: false, error: '同步码无效' });
  const slot = 'korean-note:ocr-key:' + code;
  try {
    if (!(await kv(['EXISTS', 'korean-note:sync:' + code]))) return res.status(404).json({ ok: false, error: '云端还没有笔记，请先同步一次' });
    if (body.action === 'get') return res.status(200).json({ ok: true, key: (await kv(['GET', slot])) || null });
    if (body.action === 'remove') { await kv(['DEL', slot]); return res.status(200).json({ ok: true }); }
    if (body.action === 'set') {
      const key = String(body.key || '');
      if (!/^[A-Za-z0-9_-]{8,64}$/.test(key)) return res.status(400).json({ ok: false, error: '识别 key 格式不对' });
      await kv(['SET', slot, key]);
      return res.status(200).json({ ok: true });
    }
    return res.status(400).json({ ok: false, error: '不支持的操作' });
  } catch (e) {
    return res.status(500).json({ ok: false, error: '操作失败，请稍后再试' });
  }
};
