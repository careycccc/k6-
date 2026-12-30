import { AdminLogin } from '../k6/tests/api/login/adminlogin.test.js';
import { sendQueryRequest } from '../k6/tests/api/common/request.js';

export const options = { vus: 1, iterations: 1 };

export default function () {
    const token = AdminLogin(true, '3004');
    if (!token) {
        console.log('登录失败');
        return;
    }
    const pageRes = sendQueryRequest({ pageNo: 1, pageSize: 20 }, '/api/TenantForm/GetPageList', 'peek3004', false, token, true);
    const list = (pageRes && pageRes.list) || [];
    const enabled = list.filter((i) => i.state === 1).slice(0, 2);
    console.log(`启用记录(前2条): ${JSON.stringify(enabled.map((i) => ({ id: i.id, name: i.workOrderTypeName, typeId: i.workOrderTypeId })))}`);
}
