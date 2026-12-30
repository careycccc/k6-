/**
 * 一次性诊断脚本（.scratch 临时文件，不进交付物）
 * 用从浏览器已登录态提取的真实 3008 后台 token，只读查询工单配置全量记录，
 * 分析哪些是「启用状态」且缺少印尼语(id)翻译的，用于决策范围，不做任何写操作。
 */
import { sendQueryRequest, sendRequest } from '../k6/tests/api/common/request.js';

const TOKEN = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpYXQiOiIxNzk4NTI1ODI4IiwibmJmIjoiMTc5ODUyNTgyOCIsImV4cCI6IjE3OTg2MTIyMjgiLCJodHRwOi8vc2NoZW1hcy5taWNyb3NvZnQuY29tL3dzLzIwMDgvMDYvaWRlbnRpdHkvY2xhaW1zL2V4cGlyYXRpb24iOiIyMDI2LzEyLzMwIDA2OjMwOjI4IiwiaHR0cDovL3NjaGVtYXMubWljcm9zb2Z0LmNvbS93cy8yMDA4LzA2L2lkZW50aXR5L2NsYWltcy9yb2xlIjoiQWNjZXNzX1Rva2VuIiwiVGVuYW50SWQiOiIzMDA4IiwiVXNlcklkIjoiODAwMTg0IiwiVXNlck5hbWUiOiJjYXJleTMwMDQiLCJBZ2VudElkIjoiMCIsIkxvZ2luVGltZSI6IjIwMjYvMTIvMjkgMDY6MzA6MjgiLCJMb2dpbklQQWRkcmVzcyI6IjkxLjcyLjEwOC4yIiwiSXNCaW5kR29vZ2xlIjoiMSIsIkxvZ2luVGltZXMiOiI1IiwiVG9rZW5UeXBlIjoiQWNjZXNzX1Rva2VuIiwiVXNlclR5cGUiOiIwIiwiSXNTdXBlckFkbWluIjoiRmFsc2UiLCJTeXNDdXJyZW5jeSI6IklEUiIsIlBlcm1pc3Npb25MZXZlbCI6IjAiLCJHcm91cENvZGUiOiIiLCJJc0dyb3VwVXNlciI6IkZhbHNlIiwiVGVuYW50U2NvcGVUeXBlIjoiMCIsIlRlbmFudElkcyI6IiIsIlRlbmFudENvdW50cmllcyI6IiIsImlzcyI6Imp3dElzc3VlciIsImF1ZCI6ImxvdHRlcnlUaWNrZXQifQ.sdg3x_pDcnoauR8znj0WHMApQDgORuJiVZvjXKH7Rbo';

export const options = { vus: 1, iterations: 1 };
const TARGET_IDS = __ENV.TARGET_IDS ? __ENV.TARGET_IDS.split(',').map((s) => Number(s.trim())) : null;

export default function () {
    const res = sendQueryRequest(
        { pageNo: 1, pageSize: 200 },
        '/api/TenantForm/GetPageList', 'diag3008', false, TOKEN, true
    );

    if (TARGET_IDS) {
        for (const id of TARGET_IDS) {
            const item = (res.list || []).find((i) => i.id === id);
            const detail = sendRequest({ id }, '/api/TenantForm/Get', 'diag3008', false, TOKEN, true);
            console.log(`---- id=${id} item=${JSON.stringify(item)} ----`);
            console.log(`detail=${JSON.stringify(detail)}`);
        }
        return;
    }

    console.log('GetPageList raw: ' + JSON.stringify(res).slice(0, 500));

    const list = (res && res.list) || [];
    console.log(`总记录数: ${list.length}`);

    const enabled = list.filter((it) => it.state === 1);
    console.log(`启用状态记录数: ${enabled.length}`);

    const missing = [];
    const hasId = [];
    const emptyContent = [];
    for (const item of enabled) {
        const detail = sendRequest({ id: item.id }, '/api/TenantForm/Get', 'diag3008', false, TOKEN, true);
        const td = detail && detail.translationData;
        const idEntry = td && td.find((t) => t.language === 'id');
        if (!idEntry) {
            missing.push({
                id: item.id,
                name: item.workOrderTypeName || item.name,
                isLoginForm: item.isLoginForm,
                sort: item.sort,
                workOrderTypeId: item.workOrderTypeId,
                langs: td ? td.map((t) => t.language) : null
            });
            continue;
        }
        const titleEmpty = !idEntry.formTitles || !idEntry.formTitles.text;
        const fieldsEmpty = (idEntry.fields || []).filter((f) => !f.name || !f.name.text);
        if (titleEmpty || fieldsEmpty.length > 0) {
            emptyContent.push({
                id: item.id,
                name: item.workOrderTypeName || item.name,
                titleEmpty,
                emptyFieldTypes: fieldsEmpty.map((f) => f.type),
                title: idEntry.formTitles && idEntry.formTitles.text
            });
        } else {
            hasId.push({ id: item.id, name: item.workOrderTypeName || item.name, sort: item.sort });
        }
    }
    console.log(`标题/字段文本为空的问题记录: ${emptyContent.length}`);
    console.log('EMPTY_CONTENT_JSON_START');
    console.log(JSON.stringify(emptyContent));
    console.log('EMPTY_CONTENT_JSON_END');

    console.log(`已有印尼语翻译: ${hasId.length}`);
    console.log(`缺少印尼语翻译(需要处理): ${missing.length}`);
    console.log('MISSING_LIST_JSON_START');
    console.log(JSON.stringify(missing));
    console.log('MISSING_LIST_JSON_END');
}
