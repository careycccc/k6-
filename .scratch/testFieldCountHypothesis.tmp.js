import { sleep } from 'k6';
import { sendRequest } from '../k6/tests/api/common/request.js';

const TOKEN = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpYXQiOiIxNzk4NTI1ODI4IiwibmJmIjoiMTc5ODUyNTgyOCIsImV4cCI6IjE3OTg2MTIyMjgiLCJodHRwOi8vc2NoZW1hcy5taWNyb3NvZnQuY29tL3dzLzIwMDgvMDYvaWRlbnRpdHkvY2xhaW1zL2V4cGlyYXRpb24iOiIyMDI2LzEyLzMwIDA2OjMwOjI4IiwiaHR0cDovL3NjaGVtYXMubWljcm9zb2Z0LmNvbS93cy8yMDA4LzA2L2lkZW50aXR5L2NsYWltcy9yb2xlIjoiQWNjZXNzX1Rva2VuIiwiVGVuYW50SWQiOiIzMDA4IiwiVXNlcklkIjoiODAwMTg0IiwiVXNlck5hbWUiOiJjYXJleTMwMDQiLCJBZ2VudElkIjoiMCIsIkxvZ2luVGltZSI6IjIwMjYvMTIvMjkgMDY6MzA6MjgiLCJMb2dpbklQQWRkcmVzcyI6IjkxLjcyLjEwOC4yIiwiSXNCaW5kR29vZ2xlIjoiMSIsIkxvZ2luVGltZXMiOiI1IiwiVG9rZW5UeXBlIjoiQWNjZXNzX1Rva2VuIiwiVXNlclR5cGUiOiIwIiwiSXNTdXBlckFkbWluIjoiRmFsc2UiLCJTeXNDdXJyZW5jeSI6IklEUiIsIlBlcm1pc3Npb25MZXZlbCI6IjAiLCJHcm91cENvZGUiOiIiLCJJc0dyb3VwVXNlciI6IkZhbHNlIiwiVGVuYW50U2NvcGVUeXBlIjoiMCIsIlRlbmFudElkcyI6IiIsIlRlbmFudENvdW50cmllcyI6IiIsImlzcyI6Imp3dElzc3VlciIsImF1ZCI6ImxvdHRlcnlUaWNrZXQifQ.sdg3x_pDcnoauR8znj0WHMApQDgORuJiVZvjXKH7Rbo';

// 挑一条此前从未被任何脚本测试尝试过的"字段完全为空"记录来做干净验证。
const FORM_ID = 300388; // 修改银行信息, 需要 BankName + ImageUpload + TextContent 3个字段

export const options = { vus: 1, iterations: 1 };

function get() {
    return sendRequest({ id: FORM_ID }, '/api/TenantForm/Get', 'testCnt', false, TOKEN, true);
}

function update(fields, label) {
    const detail = get();
    const idEntry = detail.translationData.find((t) => t.language === 'id');
    const payload = {
        id: FORM_ID,
        type: detail.type,
        iconPath: detail.iconPath,
        isLoginForm: detail.isLoginForm,
        dailySubmissionLimit: detail.dailySubmissionLimit || 0,
        state: detail.state,
        sort: detail.sort,
        language: 'id',
        translationData: [{ language: 'id', formTitles: { id: 0, text: idEntry.formTitles.text || 'Ubah Informasi Bank' }, fields, outLinks: [] }],
        fieldIdsToRemove: []
    };
    const r = sendRequest(payload, '/api/TenantForm/Update', 'testCnt', false, TOKEN, true);
    console.log(`[${label}] fields数=${fields.length} result=${JSON.stringify(r)}`);
    return r;
}

export default function () {
    const detail0 = get();
    console.log('初始状态: ' + JSON.stringify(detail0));

    // 第1个字段：BankName
    update([{ id: 0, name: { id: 0, text: 'Nama Bank' }, type: 'BankName', isRequired: 1, isDefault: false }], '新增第1个字段');
    sleep(1);

    let d1 = get();
    const idEntry1 = d1.translationData.find((t) => t.language === 'id');
    const f1 = idEntry1.fields.map((f) => ({ id: f.id, name: { id: f.name.id || 0, text: f.name.text }, type: f.type, isRequired: f.isRequired !== undefined ? f.isRequired : 1, isDefault: true }));
    console.log('第1步后 fields=' + JSON.stringify(f1));

    // 第2个字段：ImageUpload
    update(f1.concat([{ id: 0, name: { id: 0, text: 'Unggah Gambar' }, type: 'ImageUpload', isRequired: 1, isDefault: false }]), '新增第2个字段');
    sleep(1);

    let d2 = get();
    const idEntry2 = d2.translationData.find((t) => t.language === 'id');
    const f2 = idEntry2.fields.map((f) => ({ id: f.id, name: { id: f.name.id || 0, text: f.name.text }, type: f.type, isRequired: f.isRequired !== undefined ? f.isRequired : 1, isDefault: true }));
    console.log('第2步后 fields=' + JSON.stringify(f2));

    // 第3个字段：TextContent（关键：这一步字段总数会从2变成3，验证是否必然失败）
    update(f2.concat([{ id: 0, name: { id: 0, text: 'Konten Teks' }, type: 'TextContent', isRequired: 1, isDefault: false }]), '新增第3个字段(关键验证点)');
    sleep(1);

    const final = get();
    console.log('最终状态: ' + JSON.stringify(final));
}
