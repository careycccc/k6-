import { sendRequest } from '../k6/tests/api/common/request.js';
const TOKEN = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpYXQiOiIxNzk4NTI1ODI4IiwibmJmIjoiMTc5ODUyNTgyOCIsImV4cCI6IjE3OTg2MTIyMjgiLCJodHRwOi8vc2NoZW1hcy5taWNyb3NvZnQuY29tL3dzLzIwMDgvMDYvaWRlbnRpdHkvY2xhaW1zL2V4cGlyYXRpb24iOiIyMDI2LzEyLzMwIDA2OjMwOjI4IiwiaHR0cDovL3NjaGVtYXMubWljcm9zb2Z0LmNvbS93cy8yMDA4LzA2L2lkZW50aXR5L2NsYWltcy9yb2xlIjoiQWNjZXNzX1Rva2VuIiwiVGVuYW50SWQiOiIzMDA4IiwiVXNlcklkIjoiODAwMTg0IiwiVXNlck5hbWUiOiJjYXJleTMwMDQiLCJBZ2VudElkIjoiMCIsIkxvZ2luVGltZSI6IjIwMjYvMTIvMjkgMDY6MzA6MjgiLCJMb2dpbklQQWRkcmVzcyI6IjkxLjcyLjEwOC4yIiwiSXNCaW5kR29vZ2xlIjoiMSIsIkxvZ2luVGltZXMiOiI1IiwiVG9rZW5UeXBlIjoiQWNjZXNzX1Rva2VuIiwiVXNlclR5cGUiOiIwIiwiSXNTdXBlckFkbWluIjoiRmFsc2UiLCJTeXNDdXJyZW5jeSI6IklEUiIsIlBlcm1pc3Npb25MZXZlbCI6IjAiLCJHcm91cENvZGUiOiIiLCJJc0dyb3VwVXNlciI6IkZhbHNlIiwiVGVuYW50U2NvcGVUeXBlIjoiMCIsIlRlbmFudElkcyI6IiIsIlRlbmFudENvdW50cmllcyI6IiIsImlzcyI6Imp3dElzc3VlciIsImF1ZCI6ImxvdHRlcnlUaWNrZXQifQ.sdg3x_pDcnoauR8znj0WHMApQDgORuJiVZvjXKH7Rbo';
export const options = { vus: 1, iterations: 1 };

export default function () {
    const id = 300349;
    const detail = sendRequest({ id }, '/api/TenantForm/Get', 'test', false, TOKEN, true);
    const entry = detail.translationData[0];
    const payload = {
        id,
        type: detail.type,
        iconPath: detail.iconPath || '',
        isLoginForm: 1,
        dailySubmissionLimit: 0,
        state: 1,
        sort: 1998,
        language: 'id',
        translationData: [
            {
                language: 'id',
                formTitles: entry.formTitles,
                fields: [
                    ...entry.fields.map((f) => ({ id: f.id, name: f.name, type: f.type, isRequired: f.isRequired, isDefault: true })),
                    { id: 0, name: { id: 0, text: 'IFSC' }, type: 'IFSC', isRequired: 1, isDefault: false }
                ],
                outLinks: []
            }
        ],
        fieldIdsToRemove: []
    };
    const result = sendRequest(payload, '/api/TenantForm/Update', 'test', false, TOKEN, true);
    console.log(`add 2nd field result: ${JSON.stringify(result)}`);
}
