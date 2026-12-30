import { sleep } from 'k6';
import { sendRequest } from '../k6/tests/api/common/request.js';
const TOKEN = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpYXQiOiIxNzk4NTI1ODI4IiwibmJmIjoiMTc5ODUyNTgyOCIsImV4cCI6IjE3OTg2MTIyMjgiLCJodHRwOi8vc2NoZW1hcy5taWNyb3NvZnQuY29tL3dzLzIwMDgvMDYvaWRlbnRpdHkvY2xhaW1zL2V4cGlyYXRpb24iOiIyMDI2LzEyLzMwIDA2OjMwOjI4IiwiaHR0cDovL3NjaGVtYXMubWljcm9zb2Z0LmNvbS93cy8yMDA4LzA2L2lkZW50aXR5L2NsYWltcy9yb2xlIjoiQWNjZXNzX1Rva2VuIiwiVGVuYW50SWQiOiIzMDA4IiwiVXNlcklkIjoiODAwMTg0IiwiVXNlck5hbWUiOiJjYXJleTMwMDQiLCJBZ2VudElkIjoiMCIsIkxvZ2luVGltZSI6IjIwMjYvMTIvMjkgMDY6MzA6MjgiLCJMb2dpbklQQWRkcmVzcyI6IjkxLjcyLjEwOC4yIiwiSXNCaW5kR29vZ2xlIjoiMSIsIkxvZ2luVGltZXMiOiI1IiwiVG9rZW5UeXBlIjoiQWNjZXNzX1Rva2VuIiwiVXNlclR5cGUiOiIwIiwiSXNTdXBlckFkbWluIjoiRmFsc2UiLCJTeXNDdXJyZW5jeSI6IklEUiIsIlBlcm1pc3Npb25MZXZlbCI6IjAiLCJHcm91cENvZGUiOiIiLCJJc0dyb3VwVXNlciI6IkZhbHNlIiwiVGVuYW50U2NvcGVUeXBlIjoiMCIsIlRlbmFudElkcyI6IiIsIlRlbmFudENvdW50cmllcyI6IiIsImlzcyI6Imp3dElzc3VlciIsImF1ZCI6ImxvdHRlcnlUaWNrZXQifQ.sdg3x_pDcnoauR8znj0WHMApQDgORuJiVZvjXKH7Rbo';
export const options = { vus: 1, iterations: 1 };

const DIRTY_IDS = [300349,300348,300350,300351,300352,300353,300354,300355,300356,300358,300357,300361,300360,300359,300365,300364,300363,300362,300335,300392,300391,300390,300387,300369,300368,300367,300366,300388,300370,300389,300386,300385,300384,300383,300382,300381,300380,300379,300378,300377,300376,300375,300374,300373,300372,300371];

export default function () {
    let ok = 0;
    let fail = 0;
    for (const id of DIRTY_IDS) {
        const res = sendRequest({ id, state: 0 }, '/api/TenantForm/SwitchState', 'disableDirty', false, TOKEN, true);
        if (res && res.msgCode === 0) {
            ok++;
        } else {
            fail++;
            console.log(`FAIL id=${id} res=${JSON.stringify(res)}`);
        }
        sleep(0.3);
    }
    console.log(`禁用完成: 成功=${ok}, 失败=${fail}, 总数=${DIRTY_IDS.length}`);
}
