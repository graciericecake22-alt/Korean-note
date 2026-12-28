// 韩语笔记本 · 云同步接口
// 用 Vercel 自带的 Upstash Redis（KV）存一份 JSON 数据，key 是用户自己设的「同步码」。
// GET  /api/sync?code=XXXX   -> 读取该同步码对应的最新数据
// POST /api/sync?code=XXXX   -> 写入该同步码对应的最新数据（body 是 JSON）
//
// 这是个人学习笔记用的轻量同步，没有账号体系：知道同步码就能读写，
// 所以同步码请设成不容易被猜到的随机字符串，不要告诉别人。

const KV_URL = process.env.KV_REST_API_URL;
const KV_TOKEN = process.env.KV_REST_API_TOKEN;

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function keyFor(code) {
  return 'korean-note:sync:' + code;
}

module.exports = async function handler(req, res) {
  setCors(res);

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  if (!KV_URL || !KV_TOKEN) {
    res.status(500).json({ ok: false, error: 'KV 数据库未配置（缺少 KV_REST_API_URL / KV_REST_API_TOKEN 环境变量）' });
    return;
  }

  const code = (req.query && req.query.code ? String(req.query.code) : '').trim();
  if (!code || code.length < 3 || code.length > 64) {
    res.status(400).json({ ok: false, error: '同步码无效（需要 3-64 个字符）' });
    return;
  }

  const key = keyFor(code);

  try {
    if (req.method === 'GET') {
      const r = await fetch(KV_URL + '/get/' + encodeURIComponent(key), {
        headers: { Authorization: 'Bearer ' + KV_TOKEN },
      });
      const j = await r.json();
      if (j.result == null) {
        res.status(200).json({ ok: true, exists: false, data: null });
        return;
      }
      let data = null;
      try { data = JSON.parse(j.result); } catch (e) { data = null; }
      res.status(200).json({ ok: true, exists: !!data, data });
      return;
    }

    if (req.method === 'POST') {
      let body = req.body;
      if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch (e) { body = null; }
      }
      if (!body || typeof body !== 'object') {
        res.status(400).json({ ok: false, error: '请求体不是合法 JSON' });
        return;
      }
      const headers = { Authorization: 'Bearer ' + KV_TOKEN };
      const cur = await (await fetch(KV_URL + '/get/' + encodeURIComponent(key), { headers })).json();
      if (cur.error) {
        res.status(502).json({ ok: false, error: 'KV 读取失败' });
        return;
      }
      if (cur.result != null) {
        let old = null;
        try { old = JSON.parse(cur.result); } catch (e) { old = null; }
        const count = (d, id) => {
          const n = d && d.notebooks && d.notebooks[id] && d.notebooks[id].notes;
          return Array.isArray(n) ? n.length : 0;
        };
        const ids = Object.keys((old && old.notebooks) || {});
        // 空笔记本不能覆盖云端已有的笔记（逐条删到最后一条仍然允许）
        if (ids.some(id => body.notebooks && body.notebooks[id] && count(old, id) > 1 && count(body, id) === 0)) {
          res.status(409).json({ ok: false, error: '已拦截：空笔记本不能覆盖云端已有的笔记' });
          return;
        }
        // 旧版页面不认识新增的笔记本，上传时不会带上：保留云端原有的那本
        ids.forEach(id => {
          if (!body.notebooks || typeof body.notebooks !== 'object') body.notebooks = {};
          if (!body.notebooks[id]) body.notebooks[id] = old.notebooks[id];
        });
        // 每天第一次写入前，把旧数据留一份，保存 30 天
        if (ids.some(id => count(old, id) > 0)) {
          const day = new Date().toISOString().slice(0, 10);
          const b = await (await fetch(KV_URL, {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify(['SET', 'korean-note:backup:' + code + ':' + day, cur.result, 'EX', 2592000, 'NX']),
          })).json();
          if (b.error) {
            res.status(502).json({ ok: false, error: '云端备份失败，本次没有写入' });
            return;
          }
        }
      }
      const payload = JSON.stringify(body);
      const r = await fetch(KV_URL + '/set/' + encodeURIComponent(key), {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + KV_TOKEN,
          'Content-Type': 'text/plain',
        },
        body: payload,
      });
      const j = await r.json();
      if (j.result !== 'OK') {
        res.status(502).json({ ok: false, error: 'KV 写入失败' });
        return;
      }
      res.status(200).json({ ok: true });
      return;
    }

    res.status(405).json({ ok: false, error: '不支持的请求方法' });
  } catch (e) {
    res.status(500).json({ ok: false, error: String((e && e.message) || e) });
  }
};
