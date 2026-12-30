import { sendQueryRequest } from '../k6/tests/api/common/request.js';
const TOKEN = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpYXQiOiIxNzk4NTI1ODI4IiwibmJmIjoiMTc5ODUyNTgyOCIsImV4cCI6IjE3OTg2MTIyMjgiLCJodHRwOi8vc2NoZW1hcy5taWNyb3NvZnQuY29tL3dzLzIwMDgvMDYvaWRlbnRpdHkvY2xhaW1zL2V4cGlyYXRpb24iOiIyMDI2LzEyLzMwIDA2OjMwOjI4IiwiaHR0cDovL3NjaGVtYXMubWljcm9zb2Z0LmNvbS93cy8yMDA4LzA2L2lkZW50aXR5L2NsYWltcy9yb2xlIjoiQWNjZXNzX1Rva2VuIiwiVGVuYW50SWQiOiIzMDA4IiwiVXNlcklkIjoiODAwMTg0IiwiVXNlck5hbWUiOiJjYXJleTMwMDQiLCJBZ2VudElkIjoiMCIsIkxvZ2luVGltZSI6IjIwMjYvMTIvMjkgMDY6MzA6MjgiLCJMb2dpbklQQWRkcmVzcyI6IjkxLjcyLjEwOC4yIiwiSXNCaW5kR29vZ2xlIjoiMSIsIkxvZ2luVGltZXMiOiI1IiwiVG9rZW5UeXBlIjoiQWNjZXNzX1Rva2VuIiwiVXNlclR5cGUiOiIwIiwiSXNTdXBlckFkbWluIjoiRmFsc2UiLCJTeXNDdXJyZW5jeSI6IklEUiIsIlBlcm1pc3Npb25MZXZlbCI6IjAiLCJHcm91cENvZGUiOiIiLCJJc0dyb3VwVXNlciI6IkZhbHNlIiwiVGVuYW50U2NvcGVUeXBlIjoiMCIsIlRlbmFudElkcyI6IiIsIlRlbmFudENvdW50cmllcyI6IiIsImlzcyI6Imp3dElzc3VlciIsImF1ZCI6ImxvdHRlcnlUaWNrZXQifQ.sdg3x_pDcnoauR8znj0WHMApQDgORuJiVZvjXKH7Rbo';
export const options = { vus: 1, iterations: 1 };
export default function () {
    const res = sendQueryRequest({ pageNo: 1, pageSize: 200 }, '/api/TenantForm/GetPageList', 'diag3008c', false, TOKEN, true);
    const list = (res && res.list) || [];
    const filtered = list.filter((it) => it.workOrderTypeId === 12);
    console.log('MATCH12: ' + JSON.stringify(filtered));
}
