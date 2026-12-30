import { sleep } from 'k6';
import { sendRequest } from '../k6/tests/api/common/request.js';

const TOKEN = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpYXQiOiIxNzk4NTI1ODI4IiwibmJmIjoiMTc5ODUyNTgyOCIsImV4cCI6IjE3OTg2MTIyMjgiLCJodHRwOi8vc2NoZW1hcy5taWNyb3NvZnQuY29tL3dzLzIwMDgvMDYvaWRlbnRpdHkvY2xhaW1zL2V4cGlyYXRpb24iOiIyMDI2LzEyLzMwIDA2OjMwOjI4IiwiaHR0cDovL3NjaGVtYXMubWljcm9zb2Z0LmNvbS93cy8yMDA4LzA2L2lkZW50aXR5L2NsYWltcy9yb2xlIjoiQWNjZXNzX1Rva2VuIiwiVGVuYW50SWQiOiIzMDA4IiwiVXNlcklkIjoiODAwMTg0IiwiVXNlck5hbWUiOiJjYXJleTMwMDQiLCJBZ2VudElkIjoiMCIsIkxvZ2luVGltZSI6IjIwMjYvMTIvMjkgMDY6MzA6MjgiLCJMb2dpbklQQWRkcmVzcyI6IjkxLjcyLjEwOC4yIiwiSXNCaW5kR29vZ2xlIjoiMSIsIkxvZ2luVGltZXMiOiI1IiwiVG9rZW5UeXBlIjoiQWNjZXNzX1Rva2VuIiwiVXNlclR5cGUiOiIwIiwiSXNTdXBlckFkbWluIjoiRmFsc2UiLCJTeXNDdXJyZW5jeSI6IklEUiIsIlBlcm1pc3Npb25MZXZlbCI6IjAiLCJHcm91cENvZGUiOiIiLCJJc0dyb3VwVXNlciI6IkZhbHNlIiwiVGVuYW50U2NvcGVUeXBlIjoiMCIsIlRlbmFudElkcyI6IiIsIlRlbmFudENvdW50cmllcyI6IiIsImlzcyI6Imp3dElzc3VlciIsImF1ZCI6ImxvdHRlcnlUaWNrZXQifQ.sdg3x_pDcnoauR8znj0WHMApQDgORuJiVZvjXKH7Rbo';

const FORM_ID = 300327; // 修改IFSC自动化, 当前state:0, 已有BankAccountNumber+IFSC, 缺PhoneEmailCaptcha

export const options = { vus: 1, iterations: 1 };

function get() {
    return sendRequest({ id: FORM_ID }, '/api/TenantForm/Get', 'finish300327', false, TOKEN, true);
}

export default function () {
    const detail = get();
    console.log('初始状态: ' + JSON.stringify(detail));
    const idEntry = detail.translationData.find((t) => t.language === 'id');

    const keptFields = idEntry.fields.map((f) => ({ id: f.id, name: { id: f.name.id || 0, text: f.name.text }, type: f.type, isRequired: f.isRequired !== undefined ? f.isRequired : 1, isDefault: true }));
    const newFields = keptFields.concat([
        { id: 0, name: { id: 0, text: 'Kode Verifikasi Telepon/Email' }, type: 'PhoneEmailCaptcha', isRequired: 1, isDefault: false }
    ]);

    const payload = {
        id: FORM_ID,
        type: detail.type,
        iconPath: detail.iconPath,
        isLoginForm: detail.isLoginForm,
        dailySubmissionLimit: detail.dailySubmissionLimit || 0,
        state: 1, // 用户明确要求: 保存后记得启用
        sort: detail.sort,
        language: 'id',
        translationData: [{
            language: 'id',
            formTitles: idEntry.formTitles, // 保留原始真实id(618059)，不写0
            fields: newFields,
            outLinks: []
        }],
        fieldIdsToRemove: []
    };
    const result = sendRequest(payload, '/api/TenantForm/Update', 'finish300327', false, TOKEN, true);
    console.log('补字段+启用提交结果: ' + JSON.stringify(result));

    sleep(1);
    const final = get();
    console.log('最终状态: ' + JSON.stringify(final));
}
