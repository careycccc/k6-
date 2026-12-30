import { AdminLogin } from '../k6/tests/api/login/adminlogin.test.js';
import { sendRequest } from '../k6/tests/api/common/request.js';

export const options = { vus: 1, iterations: 1 };

export default function () {
    const token = AdminLogin(true, '3008');
    if (!token) {
        console.log('登录失败');
        return;
    }
    const id = 300264;
    const detail = sendRequest({ id }, '/api/TenantForm/Get', 'fixDup300264', false, token, true);
    console.log(`修复前: ${JSON.stringify(detail)}`);

    const payload = {
        id,
        type: detail.type === undefined ? 1 : detail.type, // workOrderTypeId，见 appendOrderLanguage.js 注释，但此处没有拿到 workOrderTypeId，改用下方固定值
        iconPath: detail.iconPath,
        isLoginForm: detail.isLoginForm,
        dailySubmissionLimit: detail.dailySubmissionLimit || 0,
        state: detail.state,
        sort: detail.sort,
        language: 'id',
        translationData: [
            {
                language: 'id',
                formTitles: { id: 618167, text: 'Tautan eksternal - Belum masuk' },
                fields: [],
                // 只保留用户手动填的那条(id:618168, name:google, 无尾斜杠的 link)，
                // 去掉脚本误建的重复项(同样 id:618168 但 name:Google 带尾斜杠)。
                outLinks: [{ id: 618168, name: 'google', link: 'https://www.google.com' }]
            }
        ],
        fieldIdsToRemove: []
    };
    // type 必须传 workOrderTypeId(=1，外部链接)，不是 detail.type(登录态标记 0/1)
    payload.type = 1;

    const result = sendRequest(payload, '/api/TenantForm/Update', 'fixDup300264', false, token, true);
    console.log(`提交结果: ${JSON.stringify(result)}`);

    const after = sendRequest({ id }, '/api/TenantForm/Get', 'fixDup300264', false, token, true);
    console.log(`修复后: ${JSON.stringify(after)}`);
}
