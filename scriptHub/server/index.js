/**
 * k6 脚本聚合执行平台 —— 启动入口。
 *
 * 启动：node scriptHub/server/index.js
 * 端口：默认 4600，可用环境变量 SCRIPT_HUB_PORT 覆盖。
 */

const http = require('http');
const { handleRequest } = require('./routes');

const PORT = parseInt(process.env.SCRIPT_HUB_PORT, 10) || 4600;

const server = http.createServer((req, res) => {
    handleRequest(req, res);
});

server.listen(PORT, () => {
    console.log(`\n[ScriptHub] k6 脚本聚合执行平台已启动`);
    console.log(`[ScriptHub] 浏览器打开: http://localhost:${PORT}\n`);
});
