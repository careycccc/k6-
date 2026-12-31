/**
 * 结构化"报表结果"上报协议 —— 给 scriptHub Web 面板"查看日志"按钮旁的
 * "报表结果"按钮用。用户原话"这种验证结果有报表的我希望能在日志按钮旁边
 * 新增一个报表结果按钮，需要把最后重要的报表能美观的展示出来，不然混在
 * 日志一起看着真的很难受"。
 *
 * 跟 testcaseMarker.js 的 reportTestCase() 是同一套设计思路(##TAG## base64json)，
 * 复用项目已有的 marker 扫描基础设施(liveRunner.js/runner.js 里的 MARKER_RE，
 * 无条件扫描 k6 脚本 console.log 落地的 stderr)，不需要改动任何 Runner 包装层
 * 或 scriptHub 后端代码——用 ##REPORT## 这个独立的 tag，跟既有的 ##TESTCASE##
 * 互不干扰，前端按 tag 分流渲染(##TESTCASE## 走原有的"业务结论标记"区块，
 * ##REPORT## 单独走新的"报表结果"抽屉，不混在一起)。
 *
 * 用 console.log 而非直接写文件的理由跟 reportTestCase 完全一致：不管加不加
 * -q，k6 固定把 console.log 转发到 stderr；就算脚本是被 Node Runner 包装器
 * (execMode:'node') spawn 出来的子进程，Runner 自己也会把子进程 stderr 原样
 * process.stderr.write 透传出去——scriptHub 对子进程 stderr 的扫描是无条件的
 * (不分 execMode)，所以这行 marker 不需要改任何 Runner.js 文件就能被扫到。
 */
import encoding from 'k6/encoding';

/**
 * 上报一块"报表结果"，用于在 scriptHub Web 面板独立于滚动日志流美观展示。
 * 查询范围跨多天的场景，按天调用一次(每次一个独立的 title)，不要攒到一个
 * 大对象里最后打一个 marker——跟用户已经要求的"多天要分天打印"保持一致，
 * 前端也按 marker 条数逐块渲染，天然分隔。
 *
 * @param {object} f
 * @param {string} [f.title] - 这块报表的标题(比如带日期的"2026-12-30（商户 3004）")
 * @param {Array<object>} [f.sections] - 报表里的若干独立板块，每个 section 结构：
 *   { heading, kind: 'table'|'json'|'text', columns?, rows?, json?, text?, totalLabel?, totalValue? }
 *     - kind='table'：按 columns(字符串数组) + rows(二维数组，每行元素个数跟 columns 对应)
 *       渲染表格；totalLabel/totalValue 可选，渲染在表格下方(对应人工核对表的"总计"行)。
 *     - kind='json'：按 json 原样格式化展示(用于报表接口原始返回值这类没有固定列的内容)。
 *     - kind='text'：按 text 原样展示(兜底，不建议新脚本优先使用这个)。
 */
export function reportResult(f) {
    f = f || {};
    const payload = {
        title: f.title !== undefined ? String(f.title) : '',
        sections: Array.isArray(f.sections) ? f.sections : [],
    };
    console.log(`##REPORT## ${encoding.b64encode(JSON.stringify(payload))}`);
}
