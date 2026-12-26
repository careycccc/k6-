/**
 * 「需求特殊说明」—— 记录容易被遗忘/混淆的特殊业务规则(比如"充值未到账"按钮
 * 什么时机出现、"集团导出"什么条件下第一格才有商户号这类零散但重要的说明)，
 * 复盘/新同事上手时能直接查。
 *
 * 按用户要求，数据直接落在 k6/ 目录下的一个 md 文件里(不是 JSON/ndjson)——这样
 * 这份说明本身就是一份可以直接用任何编辑器打开看、也能手动补充的项目文档，不是
 * 锁在数据库里只能通过这个页面才能看到的东西。
 *
 * 文件格式：每条记录用 `<!--REQNOTE id=N time="..."-->` 这行 HTML 注释打头做分隔
 * 标记(GitHub/VSCode 的 markdown 预览里不可见，不影响阅读)，下一行是 `## 需求名称`，
 * 再往下到下一个 REQNOTE 标记之前的内容就是需求描述原文(允许多行/markdown)。
 * 只要不在正文里手打这个标记本身，可以放心手动编辑/增删这个文件，程序这边照样
 * 能正常解析；id 不连续、乱序也没关系，解析不依赖顺序。
 */

const fs = require('fs');
const path = require('path');

const NOTES_FILE = path.join(__dirname, '..', '..', 'k6', 'REQUIREMENT_NOTES.md');

const HEADER = `# 需求特殊说明记录

> 本文件由 scriptHub「需求特殊说明」模块维护，记录容易被忽略/混淆的特殊业务规则。
> 每条记录以 \`<!--REQNOTE id=N time="..."-->\` 这行注释作分隔标记，正文里请不要
> 手打这个标记本身，否则会影响解析；其它内容可以放心直接在这里手动编辑/增删。
`;

const RECORD_RE = /<!--REQNOTE\s+id=(\d+)\s+time="([^"]*)"-->\s*\n##\s*(.*)\n([\s\S]*?)(?=\n<!--REQNOTE|\s*$)/g;

function readRaw() {
    try {
        return fs.readFileSync(NOTES_FILE, 'utf-8').replace(/\r\n/g, '\n');
    } catch (e) {
        return '';
    }
}

/** 列出全部记录，id 倒序(最新的排最前面)。坏块跳过，不影响其它记录。 */
function listNotes() {
    const text = readRaw();
    const notes = [];
    let m;
    RECORD_RE.lastIndex = 0;
    while ((m = RECORD_RE.exec(text)) !== null) {
        notes.push({
            id: parseInt(m[1], 10),
            createdAt: m[2] || '',
            name: (m[3] || '').trim(),
            description: (m[4] || '').trim(),
        });
    }
    notes.sort((a, b) => b.id - a.id);
    return notes;
}

function formatTime(d) {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/**
 * 新增一条记录，append 到文件末尾(文件内物理顺序是先后新增的顺序；展示时由
 * listNotes() 按 id 倒序排，最新的仍然排最前面，不用关心物理顺序)。
 * @param {{name:string, description:string}} input
 * @returns {{id:number, name:string, description:string, createdAt:string}}
 */
function addNote(input) {
    const name = String((input && input.name) || '').trim();
    const description = String((input && input.description) || '').trim();
    if (!name) throw new Error('需求名称不能为空');
    if (!description) throw new Error('需求描述不能为空');
    if (name.includes('\n')) throw new Error('需求名称不能换行');

    const existing = listNotes();
    const nextId = existing.length > 0 ? Math.max(...existing.map((n) => n.id)) + 1 : 1;
    const createdAt = formatTime(new Date());

    fs.mkdirSync(path.dirname(NOTES_FILE), { recursive: true });
    const text = readRaw();
    const block = `\n<!--REQNOTE id=${nextId} time="${createdAt}"-->\n## ${name}\n\n${description}\n`;
    fs.writeFileSync(NOTES_FILE, (text || HEADER) + block);

    return { id: nextId, name, description, createdAt };
}

/**
 * 编辑已有记录：按 id 原地替换名称/描述，createdAt(创建时间)保持不变——
 * 语义上这个时间戳是"何时记下这条特殊说明"，编辑内容不应该把它冲掉。
 * 用的是跟 listNotes() 完全相同的单条记录正则，定位到该记录在原文件里的
 * 起止位置后做字符串级替换，不碰文件里其它记录的文本（包括用户手动编辑
 * 过的格式细节）。
 * @param {number} id
 * @param {{name:string, description:string}} input
 * @returns {{id:number, name:string, description:string, createdAt:string}}
 */
function updateNote(id, input) {
    const name = String((input && input.name) || '').trim();
    const description = String((input && input.description) || '').trim();
    if (!name) throw new Error('需求名称不能为空');
    if (!description) throw new Error('需求描述不能为空');
    if (name.includes('\n')) throw new Error('需求名称不能换行');

    const text = readRaw();
    const re = /<!--REQNOTE\s+id=(\d+)\s+time="([^"]*)"-->\s*\n##\s*(.*)\n([\s\S]*?)(?=\n<!--REQNOTE|\s*$)/g;
    let m;
    let found = null;
    while ((m = re.exec(text)) !== null) {
        if (parseInt(m[1], 10) === id) {
            found = m;
            break;
        }
    }
    if (!found) throw new Error(`未找到id=${id}的记录`);

    const createdAt = found[2] || '';
    const start = found.index;
    const end = found.index + found[0].length;
    const block = `<!--REQNOTE id=${id} time="${createdAt}"-->\n## ${name}\n\n${description}\n`;
    const newText = text.slice(0, start) + block + text.slice(end);
    fs.writeFileSync(NOTES_FILE, newText);

    return { id, name, description, createdAt };
}

module.exports = { listNotes, addNote, updateNote, NOTES_FILE };
