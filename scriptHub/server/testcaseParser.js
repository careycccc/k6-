/**
 * 用例文档解析器 —— 把项目里已有的 TESTCASES.md/testcases.md 解析成结构化数据，
 * 供前端"查看用例"抽屉展示。
 *
 * 现状（实读过项目里全部4份用例文档后的结论，不是假设）：
 *   项目里的用例文档格式并不统一——有的是"编号|用例|预期|优先级"4列，有的是
 *   "编号|内容|期望"3列，有的是"编号|case 名|组别|预期|约耗时"5列，列名也各不
 *   相同("用例"/"内容"/"case 名"/"名称"，"预期"/"期望")。这里不臆造"前置条件"
 *   "执行步骤"这些原文档没有的字段去凑一个固定模板——那样等于编造内容。而是
 *   动态识别每份文档表格的真实列，原样展示，只在语义能确定时才把列映射到更友好
 *   的展示名（比如"预期"/"期望"统一显示成"期望结果"）。以后如果哪份用例文档
 *   真按"前置条件/用例说明/执行步骤/期望结果"这个格式写，这里的列名匹配规则会
 *   自动认出来，不需要改代码。
 *
 * 识别规则：
 *   1. 按行扫描，遇到 `##`/`###` 标题就记为"当前分组"，直到下一个同级或更高级标题。
 *   2. 一段连续的 `|...|` 行，紧跟着一行形如 `|---|---|` 的分隔行，视为一个表格。
 *   3. 表格的表头里必须同时有一列名含"编号"、且至少一列名含"预期"或"期望"，才
 *      认为这是"用例表格"（用来排除"规则模型"、"待确认问题"这类同样带"编号"
 *      但不是用例清单的表格——"待确认问题"表格的列是"编号|问题|为什么重要|状态"，
 *      没有"预期/期望"列，天然被排除）。
 *   4. 表格每一行转成 { caseId, group, fields: [{label, value}] }，fields 里
 *      label 直接用原表头文字（"编号"列单独提出来做 caseId，不重复放进 fields）。
 */

const fs = require('fs');

const CASE_ID_HINTS = ['编号'];
const EXPECTED_HINTS = ['预期', '期望'];

function isHeaderSeparatorRow(line) {
    // |---|---|---| 或 |:--|--:|，允许冒号(markdown对齐语法)
    return /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line.trim());
}

function splitTableRow(line) {
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|')) s = s.slice(0, -1);
    return s.split('|').map((c) => c.trim());
}

/**
 * 原文里常见的 **粗体**、`代码` 内联语法转成轻量 HTML（不是完整 Markdown 渲染器，
 * 只处理这两种项目用例文档里实际用到的语法），同时做好 HTML 转义防止注入。
 */
function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function inlineMdToHtml(raw) {
    let s = escapeHtml(raw);
    s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    return s;
}

/**
 * 解析一份用例文档，返回 { groups: [{ title, cases: [{caseId, fields}] }] }。
 * 找不到任何符合规则的用例表格时返回 { groups: [] }（调用方据此判断"这份文档
 * 目前解析不出结构化用例"，不是报错）。
 */
function parseTestCaseFile(filePath) {
    const text = fs.readFileSync(filePath, 'utf8');
    const lines = text.split(/\r?\n/);

    const groups = [];
    let currentTitle = '(未分组)';
    let i = 0;

    while (i < lines.length) {
        const line = lines[i];
        const headingMatch = /^(#{2,4})\s+(.+)$/.exec(line);
        if (headingMatch) {
            currentTitle = headingMatch[2].trim();
            i++;
            continue;
        }

        // 探测表格起点：当前行是 |...| 且下一行是分隔行
        if (line.trim().startsWith('|') && i + 1 < lines.length && isHeaderSeparatorRow(lines[i + 1])) {
            const headerCells = splitTableRow(line);
            const caseIdIdx = headerCells.findIndex((h) => CASE_ID_HINTS.some((hint) => h.includes(hint)));
            const expectedIdx = headerCells.findIndex((h) => EXPECTED_HINTS.some((hint) => h.includes(hint)));

            if (caseIdIdx === -1 || expectedIdx === -1) {
                // 不是用例表格（比如"规则模型"/"待确认问题"表），跳过这个表格继续扫描
                i += 2;
                while (i < lines.length && lines[i].trim().startsWith('|')) i++;
                continue;
            }

            const cases = [];
            let j = i + 2; // 跳过表头行 + 分隔行
            while (j < lines.length && lines[j].trim().startsWith('|')) {
                const cells = splitTableRow(lines[j]);
                if (cells.length === headerCells.length) {
                    const caseId = cells[caseIdIdx] || '';
                    const isBlankPlaceholder = (v) => !v || /^[-—–]+$/.test(v);
                    const fields = headerCells
                        .map((label, idx) => ({ label, value: cells[idx] || '' }))
                        .filter((_, idx) => idx !== caseIdIdx && !isBlankPlaceholder(cells[idx])); // 跳过编号列本身、跳过空/占位符单元格
                    if (caseId) {
                        cases.push({
                            caseId: inlineMdToHtml(caseId),
                            fields: fields.map((f) => ({ label: inlineMdToHtml(f.label), value: inlineMdToHtml(f.value) })),
                        });
                    }
                }
                j++;
            }
            if (cases.length > 0) {
                groups.push({ title: currentTitle, cases });
            }
            i = j;
            continue;
        }

        i++;
    }

    return { groups };
}

module.exports = { parseTestCaseFile };
