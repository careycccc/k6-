import { AdminLogin } from '../k6/tests/api/login/adminlogin.test.js';
import { sendRequest } from '../k6/tests/api/common/request.js';

export const options = { vus: 1, iterations: 1 };

export default function () {
    const token = AdminLogin(true, '3008');
    if (!token) {
        console.log('登录失败');
        return;
    }
    for (const id of [300264, 300321]) {
        const detail = sendRequest({ id }, '/api/TenantForm/Get', 'checkOutLinksDedup', false, token, true);
        console.log(`id=${id} full=${JSON.stringify(detail)}`);
    }
}
