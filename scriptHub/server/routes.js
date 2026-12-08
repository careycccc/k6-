/**
 * 路由层 —— 纯 Node http（不引入 Express，避免为了几个接口给仓库根
 * package.json 新增依赖，`node scriptHub/server/index.js` 开箱即用）。
 */

const fs = require('fs');
const path = require('path');
const MENU = require('../registry/menu');
const { ALL_SCRIPTS } = require('../registry/scripts');
const { runScript } = require('./runner');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

function sendJson(res, status, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        let data = '';
        req.on('data', (chunk) => { data += chunk; });
        req.on('end', () => {
            if (!data) { resolve({}); return; }
            try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
        });
        req.on('error', reject);
    });
}

function buildMenuTree() {
    // 按一级+二级 key 统计实际挂了多少个脚本，骨架结构来自 menu.js，
    // 不在这里硬编码计数逻辑以外的业务判断。
    const counts = {};
    for (const entry of ALL_SCRIPTS) {
        const key = entry.menu.join('.');
        counts[key] = (counts[key] || 0) + 1;
    }
    return MENU.map((top) => ({
        key: top.key,
        title: top.title,
        children: (top.children || []).map((child) => ({
            key: child.key,
            title: child.title,
            scriptCount: counts[`${top.key}.${child.key}`] || 0,
        })),
    }));
}

function publicFieldsForScript(entry) {
    // 返回给前端的字段里不含任何执行细节(scriptPath/cwd 这些实现细节
    // 不需要暴露给浏览器，前端只要知道 id/标题/描述/参数 schema)。
    return {
        id: entry.id,
        menu: entry.menu,
        kind: entry.kind,
        title: entry.title,
        description: entry.description || '',
        params: entry.params,
    };
}

async function handleRequest(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;

    try {
        if (req.method === 'GET' && pathname === '/api/menu') {
            sendJson(res, 200, { menu: buildMenuTree() });
            return;
        }

        if (req.method === 'GET' && pathname === '/api/scripts') {
            const top = url.searchParams.get('top');
            const sub = url.searchParams.get('sub');
            let list = ALL_SCRIPTS;
            if (top && sub) {
                list = ALL_SCRIPTS.filter((e) => e.menu[0] === top && e.menu[1] === sub);
            }
            sendJson(res, 200, { scripts: list.map(publicFieldsForScript) });
            return;
        }

        const runMatch = pathname.match(/^\/api\/scripts\/([^/]+)\/run$/);
        if (req.method === 'POST' && runMatch) {
            const id = decodeURIComponent(runMatch[1]);
            const entry = ALL_SCRIPTS.find((e) => e.id === id);
            if (!entry) {
                sendJson(res, 404, { error: `未找到脚本: ${id}` });
                return;
            }
            let body;
            try {
                body = await readBody(req);
            } catch (e) {
                sendJson(res, 400, { error: '请求体不是合法 JSON' });
                return;
            }
            try {
                const result = await runScript(entry, body.params || {});
                sendJson(res, 200, { result });
            } catch (e) {
                sendJson(res, 400, { error: e.message });
            }
            return;
        }

        // 静态文件（仅限 public/ 目录下这几个固定文件，不做通用静态服务器）
        let filePath = null;
        if (pathname === '/' || pathname === '/index.html') filePath = path.join(PUBLIC_DIR, 'index.html');
        else if (pathname === '/app.js') filePath = path.join(PUBLIC_DIR, 'app.js');
        else if (pathname === '/style.css') filePath = path.join(PUBLIC_DIR, 'style.css');

        if (filePath) {
            fs.readFile(filePath, (err, data) => {
                if (err) { sendJson(res, 404, { error: 'not found' }); return; }
                const ext = path.extname(filePath);
                res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
                res.end(data);
            });
            return;
        }

        sendJson(res, 404, { error: 'not found' });
    } catch (e) {
        sendJson(res, 500, { error: e.message || String(e) });
    }
}

module.exports = { handleRequest };
