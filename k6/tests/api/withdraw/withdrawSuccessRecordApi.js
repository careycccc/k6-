/**
 * 首页"提现成功"滚动记录接口封装
 *
 * 对应 TESTCASES.md"开放问题"第6条（已解决，2027-01-01）：接口是
 * /api/Home/GetWithdrawSuccessRecord，POST，不需要登录。前端按
 * "昵称 Successfully withdraws 金额" 格式拼接展示。数据由后台定时任务
 * 刷新进缓存，有延迟、非实时。
 *
 * ⚠️ 2027-01-01：这是展示"该商户自己"会员提现记录的前台公开接口，必须固定
 * 走商户自己的域名，不能走集团路由判断——否则集团模式切换时可能被误路由到
 * 集团域名/跨租户域名，和其它已知的 forceTenant 踩坑同理（见
 * libs/http/tenantRequest.js 顶部注释）。所以这里固定传 forceTenant:true，
 * 直接用商户自己的域名拼接 URL，不经过 resolveQueryRoute 的路由判断。
 *
 * 请求 payload 是 tenantRequest 对所有请求都会自动拼接的"常规4个"通用字段
 * （random/language/timestamp/sign），业务层不需要额外传任何参数。
 */

import { check } from 'k6';
import { tenantRequest } from '../../../libs/http/tenantRequest.js';

const TAG = 'WithdrawSuccessRecord';

/**
 * 查询首页"提现成功"滚动记录
 * @param {string|null} [tenantId=null] 租户ID，不传则用环境变量默认值
 * @returns {Array<{nickName:string, amount:number, createTime:number}>} 滚动记录列表，失败返回[]
 */
export function getWithdrawSuccessRecord(tenantId = null) {
    const api = '/api/Home/GetWithdrawSuccessRecord';

    const response = tenantRequest(api, {}, { isDesk: true, tenantId, forceTenant: true });

    const ok = response && response.msgCode === 0 && Array.isArray(response.data);
    check(response, { [`[${TAG}] 查询应成功`]: () => ok });
    if (!ok) {
        console.error(`[${TAG}] 查询失败: msgCode=${response && response.msgCode} msg=${response && response.msg}`);
        return [];
    }
    return response.data;
}
