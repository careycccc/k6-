import { sendQueryRequest, sendRequest } from '../k6/tests/api/common/request.js';
import { orderSystemConfig } from '../k6/tests/api/activity/orderSystem/oderyconfig.js';

const TOKEN = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpYXQiOiIxNzk4NTI1ODI4IiwibmJmIjoiMTc5ODUyNTgyOCIsImV4cCI6IjE3OTg2MTIyMjgiLCJodHRwOi8vc2NoZW1hcy5taWNyb3NvZnQuY29tL3dzLzIwMDgvMDYvaWRlbnRpdHkvY2xhaW1zL2V4cGlyYXRpb24iOiIyMDI2LzEyLzMwIDA2OjMwOjI4IiwiaHR0cDovL3NjaGVtYXMubWljcm9zb2Z0LmNvbS93cy8yMDA4LzA2L2lkZW50aXR5L2NsYWltcy9yb2xlIjoiQWNjZXNzX1Rva2VuIiwiVGVuYW50SWQiOiIzMDA4IiwiVXNlcklkIjoiODAwMTg0IiwiVXNlck5hbWUiOiJjYXJleTMwMDQiLCJBZ2VudElkIjoiMCIsIkxvZ2luVGltZSI6IjIwMjYvMTIvMjkgMDY6MzA6MjgiLCJMb2dpbklQQWRkcmVzcyI6IjkxLjcyLjEwOC4yIiwiSXNCaW5kR29vZ2xlIjoiMSIsIkxvZ2luVGltZXMiOiI1IiwiVG9rZW5UeXBlIjoiQWNjZXNzX1Rva2VuIiwiVXNlclR5cGUiOiIwIiwiSXNTdXBlckFkbWluIjoiRmFsc2UiLCJTeXNDdXJyZW5jeSI6IklEUiIsIlBlcm1pc3Npb25MZXZlbCI6IjAiLCJHcm91cENvZGUiOiIiLCJJc0dyb3VwVXNlciI6IkZhbHNlIiwiVGVuYW50U2NvcGVUeXBlIjoiMCIsIlRlbmFudElkcyI6IiIsIlRlbmFudENvdW50cmllcyI6IiIsImlzcyI6Imp3dElzc3VlciIsImF1ZCI6ImxvdHRlcnlUaWNrZXQifQ.sdg3x_pDcnoauR8znj0WHMApQDgORuJiVZvjXKH7Rbo';

export const options = { vus: 1, iterations: 1 };

export default function () {
    let all = [];
    for (let p = 1; p <= 5; p++) {
        const res = sendQueryRequest({ pageNo: p, pageSize: 200 }, '/api/TenantForm/GetPageList', 'diagDirty', false, TOKEN, true);
        const list = (res && res.data && res.data.list) || (res && res.list) || [];
        if (!list.length) break;
        all = all.concat(list);
        if (res.totalCount !== undefined && all.length >= res.totalCount) break;
    }
    const dirty = all.filter((it) => it.lastUpdatedBy === 'carey_jt_000');
    console.log(`总拉取: ${all.length} 条, 脏数据候选(carey_jt_000更新过): ${dirty.length} 条`);

    const report = [];
    for (const d of dirty) {
        const detail = sendRequest({ id: d.id }, '/api/TenantForm/Get', 'diagDirty', false, TOKEN, true);
        if (!detail || !detail.translationData) {
            report.push({ id: d.id, name: d.workOrderTypeName, error: '查详情失败' });
            continue;
        }
        const idEntry = detail.translationData.find((t) => t.language === 'id');
        const candidates = (orderSystemConfig || []).filter((c) => c.queryId === d.workOrderTypeId);
        const existingTitleText = idEntry && idEntry.formTitles && idEntry.formTitles.text;
        let config = candidates[0];
        if (candidates.length > 1 && existingTitleText) {
            const m = candidates.find((c) => c.name && existingTitleText && existingTitleText.length > 0);
            // 简化：仅报告，不做精确匹配，交由人工判断
        }
        const existingTypes = ((idEntry && idEntry.fields) || []).map((f) => f.type);
        const configTypes = candidates.map((c) => (c.fields || []).map((f) => f.type));
        const missingAgainstAny = candidates.length
            ? candidates.map((c, idx) => ({
                  candidateName: c.name,
                  isLoginForm: c.isLoginForm,
                  configFieldCount: (c.fields || []).length,
                  missing: (c.fields || []).map((f) => f.type).filter((t) => existingTypes.indexOf(t) === -1)
              }))
            : [];
        report.push({
            id: d.id,
            workOrderTypeId: d.workOrderTypeId,
            name: d.workOrderTypeName,
            isLoginForm: detail.isLoginForm,
            titleText: existingTitleText || '(空)',
            existingFieldCount: existingTypes.length,
            existingTypes,
            candidates: missingAgainstAny
        });
    }

    console.log('REPORT_JSON_START');
    console.log(JSON.stringify(report));
    console.log('REPORT_JSON_END');
}
