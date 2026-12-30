import { sleep } from 'k6';
import { sendRequest } from '../k6/tests/api/common/request.js';

const TOKEN = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpYXQiOiIxNzk4NTI1ODI4IiwibmJmIjoiMTc5ODUyNTgyOCIsImV4cCI6IjE3OTg2MTIyMjgiLCJodHRwOi8vc2NoZW1hcy5taWNyb3NvZnQuY29tL3dzLzIwMDgvMDYvaWRlbnRpdHkvY2xhaW1zL2V4cGlyYXRpb24iOiIyMDI2LzEyLzMwIDA2OjMwOjI4IiwiaHR0cDovL3NjaGVtYXMubWljcm9zb2Z0LmNvbS93cy8yMDA4LzA2L2lkZW50aXR5L2NsYWltcy9yb2xlIjoiQWNjZXNzX1Rva2VuIiwiVGVuYW50SWQiOiIzMDA4IiwiVXNlcklkIjoiODAwMTg0IiwiVXNlck5hbWUiOiJjYXJleTMwMDQiLCJBZ2VudElkIjoiMCIsIkxvZ2luVGltZSI6IjIwMjYvMTIvMjkgMDY6MzA6MjgiLCJMb2dpbklQQWRkcmVzcyI6IjkxLjcyLjEwOC4yIiwiSXNCaW5kR29vZ2xlIjoiMSIsIkxvZ2luVGltZXMiOiI1IiwiVG9rZW5UeXBlIjoiQWNjZXNzX1Rva2VuIiwiVXNlclR5cGUiOiIwIiwiSXNTdXBlckFkbWluIjoiRmFsc2UiLCJTeXNDdXJyZW5jeSI6IklEUiIsIlBlcm1pc3Npb25MZXZlbCI6IjAiLCJHcm91cENvZGUiOiIiLCJJc0dyb3VwVXNlciI6IkZhbHNlIiwiVGVuYW50U2NvcGVUeXBlIjoiMCIsIlRlbmFudElkcyI6IiIsIlRlbmFudENvdW50cmllcyI6IiIsImlzcyI6Imp3dElzc3VlciIsImF1ZCI6ImxvdHRlcnlUaWNrZXQifQ.sdg3x_pDcnoauR8znj0WHMApQDgORuJiVZvjXKH7Rbo';

const FORM_ID = 300327;

export const options = { vus: 1, iterations: 1 };

function get() {
    return sendRequest({ id: FORM_ID }, '/api/TenantForm/Get', 'fix300327', false, TOKEN, true);
}

function update(payload, label) {
    let r = sendRequest(payload, '/api/TenantForm/Update', 'fix300327', false, TOKEN, true);
    console.log(`[${label}] result=${JSON.stringify(r)}`);
    if (r && r.msgCode === 13) {
        sleep(1);
        r = sendRequest(payload, '/api/TenantForm/Update', 'fix300327', false, TOKEN, true);
        console.log(`[${label}] retry result=${JSON.stringify(r)}`);
    }
    return r;
}

export default function () {
    let detail = get();
    console.log('初始状态: ' + JSON.stringify(detail));

    const idEntry = detail.translationData.find((t) => t.language === 'id');
    const bank = idEntry.fields.find((f) => f.type === 'BankAccountNumber');
    const ifsc = idEntry.fields.find((f) => f.type === 'IFSC');
    const toRemove = idEntry.fields.filter((f) => f.type !== 'BankAccountNumber' && f.type !== 'IFSC').map((f) => f.id);
    console.log('待删除字段id: ' + JSON.stringify(toRemove));

    // 步骤1：删除多余的 TextContent / Captcha 字段，同时补上银行卡号/IFSC 的翻译文本
    const step1Fields = [
        { id: bank.id, name: { id: 0, text: 'Nomor kartu bank' }, type: 'BankAccountNumber', isRequired: 1, isDefault: true },
        { id: ifsc.id, name: { id: 0, text: 'IFSC' }, type: 'IFSC', isRequired: 1, isDefault: true }
    ];
    update(
        {
            id: FORM_ID,
            type: detail.type,
            iconPath: detail.iconPath,
            isLoginForm: detail.isLoginForm,
            dailySubmissionLimit: detail.dailySubmissionLimit || 0,
            state: 0,
            sort: detail.sort,
            language: 'id',
            translationData: [{ language: 'id', formTitles: { id: 0, text: 'Ubah IFSC - Otomatis' }, fields: step1Fields, outLinks: [] }],
            fieldIdsToRemove: toRemove
        },
        '步骤1-删除多余字段+补标题+补已有2个字段翻译'
    );
    sleep(0.8);

    let detail2 = get();
    console.log('步骤1后状态: ' + JSON.stringify(detail2));
    const idEntry2 = detail2.translationData.find((t) => t.language === 'id');
    const currentFields = idEntry2.fields.map((f) => ({ id: f.id, name: { id: f.name.id || 0, text: f.name.text }, type: f.type, isRequired: f.isRequired !== undefined ? f.isRequired : 1, isDefault: true }));

    // 步骤2：新增第3个字段 PhoneEmailCaptcha（只新增1个，遵守"一次只能新建1个字段"的限制）
    const step2Fields = currentFields.concat([{ id: 0, name: { id: 0, text: 'Kode Verifikasi Telepon/Email' }, type: 'PhoneEmailCaptcha', isRequired: 1, isDefault: false }]);
    update(
        {
            id: FORM_ID,
            type: detail.type,
            iconPath: detail.iconPath,
            isLoginForm: detail.isLoginForm,
            dailySubmissionLimit: detail.dailySubmissionLimit || 0,
            state: 0,
            sort: detail.sort,
            language: 'id',
            translationData: [{ language: 'id', formTitles: { id: 0, text: 'Ubah IFSC - Otomatis' }, fields: step2Fields, outLinks: [] }],
            fieldIdsToRemove: []
        },
        '步骤2-新增PhoneEmailCaptcha字段'
    );
    sleep(0.8);

    let detail3 = get();
    console.log('步骤2后状态: ' + JSON.stringify(detail3));
    const idEntry3 = detail3.translationData.find((t) => t.language === 'id');
    const finalFields = idEntry3.fields.map((f) => ({ id: f.id, name: { id: f.name.id || 0, text: f.name.text }, type: f.type, isRequired: f.isRequired !== undefined ? f.isRequired : 1, isDefault: true }));

    // 步骤3：启用这条记录
    update(
        {
            id: FORM_ID,
            type: detail.type,
            iconPath: detail.iconPath,
            isLoginForm: detail.isLoginForm,
            dailySubmissionLimit: detail.dailySubmissionLimit || 0,
            state: 1,
            sort: detail.sort,
            language: 'id',
            translationData: [{ language: 'id', formTitles: { id: 0, text: 'Ubah IFSC - Otomatis' }, fields: finalFields, outLinks: [] }],
            fieldIdsToRemove: []
        },
        '步骤3-启用'
    );
    sleep(0.8);

    const final = get();
    console.log('最终状态: ' + JSON.stringify(final));
}
