import { sendQueryRequest } from '../k6/tests/api/common/request.js';
const TOKEN = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpYXQiOiIxNzk4NTI1ODI4IiwibmJmIjoiMTc5ODUyNTgyOCIsImV4cCI6IjE3OTg2MTIyMjgiLCJodHRwOi8vc2NoZW1hcy5taWNyb3NvZnQuY29tL3dzLzIwMDgvMDYvaWRlbnRpdHkvY2xhaW1zL2V4cGlyYXRpb24iOiIyMDI2LzEyLzMwIDA2OjMwOjI4IiwiaHR0cDovL3NjaGVtYXMubWljcm9zb2Z0LmNvbS93cy8yMDA4LzA2L2lkZW50aXR5L2NsYWltcy9yb2xlIjoiQWNjZXNzX1Rva2VuIiwiVGVuYW50SWQiOiIzMDA4IiwiVXNlcklkIjoiODAwMTg0IiwiVXNlck5hbWUiOiJjYXJleTMwMDQiLCJBZ2VudElkIjoiMCIsIkxvZ2luVGltZSI6IjIwMjYvMTIvMjkgMDY6MzA6MjgiLCJMb2dpbklQQWRkcmVzcyI6IjkxLjcyLjEwOC4yIiwiSXNCaW5kR29vZ2xlIjoiMSIsIkxvZ2luVGltZXMiOiI1IiwiVG9rZW5UeXBlIjoiQWNjZXNzX1Rva2VuIiwiVXNlclR5cGUiOiIwIiwiSXNTdXBlckFkbWluIjoiRmFsc2UiLCJTeXNDdXJyZW5jeSI6IklEUiIsIlBlcm1pc3Npb25MZXZlbCI6IjAiLCJHcm91cENvZGUiOiIiLCJJc0dyb3VwVXNlciI6IkZhbHNlIiwiVGVuYW50U2NvcGVUeXBlIjoiMCIsIlRlbmFudElkcyI6IiIsIlRlbmFudENvdW50cmllcyI6IiIsImlzcyI6Imp3dElzc3VlciIsImF1ZCI6ImxvdHRlcnlUaWNrZXQifQ.sdg3x_pDcnoauR8znj0WHMApQDgORuJiVZvjXKH7Rbo';
export const options = { vus: 1, iterations: 1 };
export default function () {
    // GetPageList 的 pageSize 实测似乎顶格也只返回约200条（totalCount 更大），
    // 分页拉全量，确保脏数据不漏查。
    let all = [];
    for (let p = 1; p <= 5; p++) {
        const res = sendQueryRequest({ pageNo: p, pageSize: 200 }, '/api/TenantForm/GetPageList', 'diagDirty', false, TOKEN, true);
        const list = (res && res.data && res.data.list) || (res && res.list) || [];
        if (!list.length) break;
        all = all.concat(list);
        if (res.totalCount !== undefined && all.length >= res.totalCount) break;
    }
    const dirty = all.filter((it) => it.lastUpdatedBy === 'carey_jt_000');
    console.log(`总拉取: ${all.length} 条`);
    console.log(`脏数据(carey_jt_000更新): ${dirty.length} 条`);
    console.log('DIRTY_JSON_START');
    console.log(JSON.stringify(dirty.map((d) => ({ id: d.id, workOrderTypeId: d.workOrderTypeId, name: d.workOrderTypeName, sort: d.sort, state: d.state, time: d.lastUpdatedTime }))));
    console.log('DIRTY_JSON_END');
}
